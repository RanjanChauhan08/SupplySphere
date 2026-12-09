"""Material requirement planning (MRP) with explainable assumptions (A05).

Method, in plain words (every result carries the numbers it came from):
  1. Baseline demand forecast per finished item = average daily shipped quantity over the history window x horizon days.
  2. Net finished-goods need = forecast + safety stock (reorder point) - available stock - quantity already in open work orders.
  3. Component gross requirement = planned production / BOM output quantity x BOM quantity x (1 + scrap).
  4. Component net requirement = gross + reorder point - available stock - open purchase quantity; a shortage is a positive net.
  5. Capacity: planned production units are compared with capacity per day x horizon days; if over, every planned quantity is
     scaled down proportionally and the report says so.
Quantities are in each item's base unit. Nothing here reads a database: the caller sends the numbers, so the result is reproducible.
"""

from decimal import ROUND_CEILING, Decimal

from fastapi import Depends, FastAPI
from pydantic import BaseModel, ConfigDict, Field

from .auth import require_service_token
from .logging import configure
from .web import install

logger = configure("INFO")
state = {"ready": True}
app = FastAPI(title="SupplySphere MRP and planning", version="1.0.0")
install(app, logger, state)
Caller = Depends(require_service_token)
Q4 = Decimal("0.0001")


class M(BaseModel):
    model_config = ConfigDict(extra="ignore")


class ItemIn(M):
    itemId: str = Field(max_length=64)
    sku: str = Field(max_length=40)
    kind: str = Field(pattern="^(raw|finished)$")
    onHand: float = Field(ge=0)
    reserved: float = Field(default=0, ge=0)
    inbound: float = Field(default=0, ge=0)  # open purchase quantity (raw) or open work-order output (finished)
    reorderPoint: float = Field(default=0, ge=0)
    leadTimeDays: int = Field(default=0, ge=0, le=365)
    shippedLast30d: float = Field(default=0, ge=0)


class BomLine(M):
    componentId: str = Field(max_length=64)
    qty: float = Field(gt=0)
    scrapPct: float = Field(default=0, ge=0, le=50)


class BomIn(M):
    itemId: str = Field(max_length=64)
    outputQty: float = Field(gt=0)
    lines: list[BomLine] = Field(max_length=100)


class MrpIn(M):
    horizonDays: int = Field(default=14, ge=1, le=180)
    historyDays: int = Field(default=30, ge=1, le=365)
    capacityUnitsPerDay: float = Field(default=0, ge=0)  # 0 = capacity not checked
    items: list[ItemIn] = Field(max_length=5000)
    boms: list[BomIn] = Field(max_length=2000)


def up(x: float) -> float:
    """Round UP to 4 decimals, so a plan never under-orders because of rounding."""
    return float(Decimal(str(x)).quantize(Q4, rounding=ROUND_CEILING))


def available(i: ItemIn) -> float:
    return max(0.0, i.onHand - i.reserved)


@app.post("/v1/mrp")
def mrp(b: MrpIn, _: str = Caller):
    items = {i.itemId: i for i in b.items}
    boms = {m.itemId: m for m in b.boms}
    forecasts, plan = [], {}
    for i in b.items:
        if i.kind != "finished":
            continue
        daily = i.shippedLast30d / b.historyDays
        forecast = daily * b.horizonDays
        net = max(0.0, forecast + i.reorderPoint - available(i) - i.inbound)
        forecasts.append(
            {
                "itemId": i.itemId,
                "sku": i.sku,
                "avgDailyDemand": round(daily, 4),
                "forecast": up(forecast),
                "explain": f"{i.shippedLast30d:g} shipped in {b.historyDays} days -> {daily:.3f}/day x {b.horizonDays} days = {forecast:.2f}",
            }
        )
        if net > 0:
            plan[i.itemId] = net

    capacity = {"checked": b.capacityUnitsPerDay > 0}
    total = sum(plan.values())
    scale = 1.0
    if b.capacityUnitsPerDay > 0:
        limit = b.capacityUnitsPerDay * b.horizonDays
        scale = min(1.0, limit / total) if total else 1.0
        capacity.update(
            {
                "capacityUnits": round(limit, 4),
                "requiredUnits": up(total),
                "utilisationPct": round(100 * total / limit, 1) if limit else 0,
                "feasible": total <= limit,
                "explain": "Required production exceeds capacity; all planned quantities were scaled down proportionally." if total > limit else "Within capacity.",
            }
        )
    production = []
    gross: dict[str, float] = {}
    notes: list[str] = []
    for item_id, need in plan.items():
        qty = need * scale
        production.append({"itemId": item_id, "sku": items[item_id].sku, "plannedQty": up(qty), "unscaledQty": up(need)})
        bom = boms.get(item_id)
        if bom is None:
            notes.append(f"{items[item_id].sku}: no active BOM, so its components could not be planned.")
            continue
        for ln in bom.lines:
            gross[ln.componentId] = gross.get(ln.componentId, 0.0) + qty / bom.outputQty * ln.qty * (1 + ln.scrapPct / 100)
    # Components that are below their reorder point are planned even when no production needs them.
    purchases, shortages = [], []
    for i in b.items:
        if i.kind != "raw":
            continue
        g = gross.get(i.itemId, 0.0)
        net = g + i.reorderPoint - available(i) - i.inbound
        if net > 1e-9:
            late = i.leadTimeDays > b.horizonDays
            purchases.append(
                {
                    "itemId": i.itemId,
                    "sku": i.sku,
                    "orderQty": up(net),
                    "orderByDay": max(0, b.horizonDays - i.leadTimeDays),
                    "late": late,
                }
            )
            shortages.append(
                {
                    "itemId": i.itemId,
                    "sku": i.sku,
                    "shortBy": up(net),
                    "explain": f"gross {g:.2f} + reorder point {i.reorderPoint:g} - available {available(i):.2f} - on order {i.inbound:g} = {net:.2f}",
                    "leadTimeDays": i.leadTimeDays,
                    "late": late,
                }
            )
    return {
        "horizonDays": b.horizonDays,
        "forecasts": forecasts,
        "plannedProduction": production,
        "purchaseSuggestions": purchases,
        "shortages": shortages,
        "capacity": capacity,
        "notes": notes,
        "assumptions": [
            "Demand is a flat baseline from recent shipments (no seasonality or trend).",
            "Available stock = released on-hand stock minus reservations; quarantined, held or rejected stock is excluded by the caller.",
            "Lead times are fixed; planned orders are not dated against a calendar.",
        ],
        "reorderPointAlerts": [
            {"itemId": i.itemId, "sku": i.sku, "available": round(available(i), 4), "reorderPoint": i.reorderPoint}
            for i in b.items
            if available(i) < i.reorderPoint
        ],
    }
