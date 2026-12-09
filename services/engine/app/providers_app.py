"""SANDBOX integrations (A08): a supplier order-confirmation API and a shipping provider. Simulations for a training
environment; nothing leaves this process. Both are idempotent by key (a repeat returns the first result).
Failure triggers: supplier code SUP-DOWN and carrier sandbox-down return 503 (the shipment variant is NOT recorded)."""

import hashlib
import threading

from fastapi import Depends, FastAPI
from pydantic import BaseModel, ConfigDict, Field

from .auth import require_service_token
from .errors import ApiError
from .logging import configure
from .web import install

logger = configure("INFO")
state = {"ready": True}
app = FastAPI(title="SupplySphere sandbox providers", version="1.0.0")
install(app, logger, state)
Caller = Depends(require_service_token)
ORDERS: dict[str, dict] = {}
SHIPMENTS: dict[str, dict] = {}
LOCK = threading.Lock()


class M(BaseModel):
    model_config = ConfigDict(extra="ignore")


class OrderLine(M):
    sku: str = Field(max_length=40)
    qty: float = Field(gt=0)


class SupplierOrderIn(M):
    idempotencyKey: str = Field(min_length=8, max_length=90)
    supplierCode: str = Field(max_length=40)
    poNumber: str = Field(max_length=40)
    lines: list[OrderLine] = Field(min_length=1, max_length=200)


@app.post("/v1/supplier/orders")
def supplier_order(b: SupplierOrderIn, _: str = Caller):
    if b.supplierCode == "SUP-DOWN":
        raise ApiError(503, "SUPPLIER_UNAVAILABLE", "Supplier API unavailable (sandbox).")
    with LOCK:
        hit = ORDERS.get(b.idempotencyKey)
        if hit is None:
            hit = {"supplierRef": "SO-" + hashlib.sha256(b.idempotencyKey.encode()).hexdigest()[:10].upper(), "status": "accepted", "lines": len(b.lines), "sandbox": True}
            ORDERS[b.idempotencyKey] = hit
    return hit


class ShipmentIn(M):
    idempotencyKey: str = Field(min_length=8, max_length=90)
    carrier: str = Field(max_length=40)
    reference: str = Field(max_length=40)
    parcels: int = Field(default=1, ge=1, le=500)


@app.post("/v1/shipments")
def shipment(b: ShipmentIn, _: str = Caller):
    if b.carrier == "sandbox-down":
        raise ApiError(503, "CARRIER_UNAVAILABLE", "Carrier API unavailable (sandbox).")
    with LOCK:
        hit = SHIPMENTS.get(b.idempotencyKey)
        if hit is None:
            hit = {"trackingNo": "TRK" + hashlib.sha256(b.idempotencyKey.encode()).hexdigest()[:12].upper(), "carrier": b.carrier, "status": "booked", "sandbox": True}
            SHIPMENTS[b.idempotencyKey] = hit
    return hit


@app.get("/v1/shipments/{key}")
def shipment_status(key: str, _: str = Caller):
    hit = SHIPMENTS.get(key)
    if hit is None:
        raise ApiError(404, "NOT_FOUND", "No such shipment.")
    return hit
