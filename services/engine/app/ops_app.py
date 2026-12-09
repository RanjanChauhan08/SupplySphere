"""Operations analytics (A06): supplier performance, inventory ageing, production yield, order fulfilment, downtime.
Pure calculations over rows the API sends; every ratio states its denominator so it can be checked by hand."""

from datetime import datetime, timezone

from fastapi import Depends, FastAPI
from pydantic import BaseModel, ConfigDict, Field

from .auth import require_service_token
from .logging import configure
from .web import install

logger = configure("INFO")
state = {"ready": True}
app = FastAPI(title="SupplySphere operations analytics", version="1.0.0")
install(app, logger, state)
Caller = Depends(require_service_token)


class M(BaseModel):
    model_config = ConfigDict(extra="ignore")


class PoLine(M):
    supplierId: str
    supplierName: str = ""
    orderedQty: float = Field(ge=0)
    receivedQty: float = Field(ge=0)
    expectedDate: str | None = None  # YYYY-MM-DD
    firstReceivedAt: str | None = None  # ISO timestamp
    rejectedQty: float = Field(default=0, ge=0)


class StockRow(M):
    sku: str
    qty: float = Field(ge=0)
    receivedAt: str
    unitCost: float = Field(default=0, ge=0)


class WorkOrderRow(M):
    sku: str
    plannedQty: float = Field(gt=0)
    outputQty: float = Field(ge=0)


class DispatchRow(M):
    requestedQty: float = Field(gt=0)
    shippedQty: float = Field(ge=0)
    createdAt: str
    shippedAt: str | None = None


class Downtime(M):
    workCenter: str
    reason: str
    minutes: float = Field(ge=0)


class AnalyticsIn(M):
    asOf: str | None = None
    poLines: list[PoLine] = Field(default_factory=list, max_length=20000)
    stock: list[StockRow] = Field(default_factory=list, max_length=20000)
    workOrders: list[WorkOrderRow] = Field(default_factory=list, max_length=20000)
    dispatches: list[DispatchRow] = Field(default_factory=list, max_length=20000)
    downtime: list[Downtime] = Field(default_factory=list, max_length=20000)


def ts(s: str) -> datetime:
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def pct(n: float, d: float) -> float | None:
    return round(100 * n / d, 1) if d else None


@app.post("/v1/analytics")
def analytics(b: AnalyticsIn, _: str = Caller):
    now = ts(b.asOf) if b.asOf else datetime.now(timezone.utc)

    sup: dict[str, dict] = {}
    for p in b.poLines:
        s = sup.setdefault(p.supplierId, {"supplierId": p.supplierId, "name": p.supplierName, "lines": 0, "onTime": 0, "dated": 0, "ordered": 0.0, "received": 0.0, "rejected": 0.0})
        s["lines"] += 1
        s["ordered"] += p.orderedQty
        s["received"] += p.receivedQty
        s["rejected"] += p.rejectedQty
        if p.expectedDate and p.firstReceivedAt:
            s["dated"] += 1
            if ts(p.firstReceivedAt).date() <= datetime.fromisoformat(p.expectedDate).date():
                s["onTime"] += 1
    suppliers = [
        {
            "supplierId": s["supplierId"],
            "name": s["name"],
            "lines": s["lines"],
            "onTimePct": pct(s["onTime"], s["dated"]),
            "fillRatePct": pct(min(s["received"], s["ordered"]), s["ordered"]),
            "rejectionPct": pct(s["rejected"], s["received"]),
            "basis": f"on-time = {s['onTime']}/{s['dated']} dated lines received by the expected date; fill rate = received/ordered quantity",
        }
        for s in sup.values()
    ]

    buckets = [("0-30", 0, 30), ("31-60", 31, 60), ("61-90", 61, 90), ("90+", 91, 10**9)]
    aging = {k: {"qty": 0.0, "value": 0.0, "batches": 0} for k, _, _ in buckets}
    for r in b.stock:
        if r.qty <= 0:
            continue
        age = max(0, (now - ts(r.receivedAt)).days)
        for k, lo, hi in buckets:
            if lo <= age <= hi:
                aging[k]["qty"] = round(aging[k]["qty"] + r.qty, 4)
                aging[k]["value"] = round(aging[k]["value"] + r.qty * r.unitCost, 2)
                aging[k]["batches"] += 1
                break

    planned = sum(w.plannedQty for w in b.workOrders)
    output = sum(w.outputQty for w in b.workOrders)
    by_sku: dict[str, list[float]] = {}
    for w in b.workOrders:
        x = by_sku.setdefault(w.sku, [0.0, 0.0])
        x[0] += w.plannedQty
        x[1] += w.outputQty
    yield_ = {"overallPct": pct(output, planned), "completedOrders": len(b.workOrders), "bySku": [{"sku": k, "yieldPct": pct(v[1], v[0])} for k, v in sorted(by_sku.items())]}

    req = sum(d.requestedQty for d in b.dispatches)
    shipped = sum(min(d.shippedQty, d.requestedQty) for d in b.dispatches)
    hours = [(ts(d.shippedAt) - ts(d.createdAt)).total_seconds() / 3600 for d in b.dispatches if d.shippedAt]
    fulfilment = {"fillRatePct": pct(shipped, req), "orders": len(b.dispatches), "avgHoursToShip": round(sum(hours) / len(hours), 1) if hours else None}

    by_wc: dict[str, float] = {}
    by_reason: dict[str, float] = {}
    for d in b.downtime:
        by_wc[d.workCenter] = by_wc.get(d.workCenter, 0.0) + d.minutes
        by_reason[d.reason] = by_reason.get(d.reason, 0.0) + d.minutes
    downtime = {
        "totalMinutes": round(sum(by_wc.values()), 1),
        "byWorkCenter": [{"workCenter": k, "minutes": round(v, 1)} for k, v in sorted(by_wc.items(), key=lambda kv: -kv[1])],
        "byReason": [{"reason": k, "minutes": round(v, 1)} for k, v in sorted(by_reason.items(), key=lambda kv: -kv[1])],
    }
    return {"asOf": now.isoformat(), "supplierPerformance": suppliers, "inventoryAging": aging, "productionYield": yield_, "orderFulfilment": fulfilment, "downtime": downtime}
