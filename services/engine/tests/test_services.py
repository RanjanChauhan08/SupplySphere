from .conftest import make_token


def item(i, kind="raw", **kw):
    base = {"itemId": i, "sku": i.upper(), "kind": kind, "onHand": 0, "reserved": 0, "inbound": 0, "reorderPoint": 0, "leadTimeDays": 3, "shippedLast30d": 0}
    base.update(kw)
    return base


def test_health_and_auth(mrp, auth):
    assert mrp.get("/health").status_code == 200
    assert mrp.post("/v1/mrp", json={"items": [], "boms": []}).status_code == 401
    bad = {"Authorization": f"Bearer {make_token(aud='other')}"}
    assert mrp.post("/v1/mrp", json={"items": [], "boms": []}, headers=bad).status_code == 401
    assert mrp.post("/v1/mrp", json={"items": [], "boms": []}, headers=auth).status_code == 200


def test_mrp_explodes_bom_with_scrap_and_explains(mrp, auth):
    body = {
        "horizonDays": 10,
        "historyDays": 30,
        "items": [item("fg", "finished", shippedLast30d=300, onHand=20), item("steel", onHand=50, inbound=0, reorderPoint=10)],
        "boms": [{"itemId": "fg", "outputQty": 2, "lines": [{"componentId": "steel", "qty": 3, "scrapPct": 10}]}],
    }
    r = mrp.post("/v1/mrp", json=body, headers=auth).json()
    assert r["forecasts"][0]["forecast"] == 100.0  # 300/30 * 10
    assert r["plannedProduction"][0]["plannedQty"] == 80.0  # 100 - 20 available
    # gross = 80/2*3*1.1 = 132 ; net = 132 + 10 - 50 = 92
    assert r["shortages"][0]["shortBy"] == 92.0
    assert "gross 132.00" in r["shortages"][0]["explain"]
    assert r["assumptions"]


def test_mrp_reserved_stock_is_not_available_and_capacity_scales(mrp, auth):
    body = {
        "horizonDays": 10,
        "capacityUnitsPerDay": 5,
        "items": [item("fg", "finished", shippedLast30d=300, onHand=0), item("rm", onHand=1000)],
        "boms": [{"itemId": "fg", "outputQty": 1, "lines": [{"componentId": "rm", "qty": 1}]}],
    }
    r = mrp.post("/v1/mrp", json=body, headers=auth).json()
    assert r["capacity"]["feasible"] is False and r["plannedProduction"][0]["plannedQty"] == 50.0
    body["items"][1]["reserved"] = 1000  # nothing available -> shortage appears
    r = mrp.post("/v1/mrp", json=body, headers=auth).json()
    assert r["shortages"][0]["shortBy"] == 50.0


def test_mrp_flags_missing_bom_and_reorder_alerts_and_rejects_bad_input(mrp, auth):
    body = {"items": [item("fg", "finished", shippedLast30d=30), item("rm", onHand=2, reorderPoint=5)], "boms": []}
    r = mrp.post("/v1/mrp", json=body, headers=auth).json()
    assert r["notes"] and r["reorderPointAlerts"][0]["sku"] == "RM"
    body["items"][0]["onHand"] = -1
    assert mrp.post("/v1/mrp", json=body, headers=auth).status_code == 422


def test_analytics_sections(ops, auth):
    body = {
        "asOf": "2026-06-30T00:00:00Z",
        "poLines": [
            {"supplierId": "s1", "supplierName": "Acme", "orderedQty": 100, "receivedQty": 100, "expectedDate": "2026-06-10", "firstReceivedAt": "2026-06-09T10:00:00Z", "rejectedQty": 5},
            {"supplierId": "s1", "supplierName": "Acme", "orderedQty": 100, "receivedQty": 50, "expectedDate": "2026-06-10", "firstReceivedAt": "2026-06-15T10:00:00Z"},
        ],
        "stock": [{"sku": "A", "qty": 10, "receivedAt": "2026-06-20T00:00:00Z", "unitCost": 2}, {"sku": "A", "qty": 5, "receivedAt": "2026-03-01T00:00:00Z", "unitCost": 2}],
        "workOrders": [{"sku": "FG", "plannedQty": 100, "outputQty": 95}, {"sku": "FG", "plannedQty": 100, "outputQty": 100}],
        "dispatches": [{"requestedQty": 10, "shippedQty": 10, "createdAt": "2026-06-01T00:00:00Z", "shippedAt": "2026-06-01T12:00:00Z"}, {"requestedQty": 10, "shippedQty": 5, "createdAt": "2026-06-02T00:00:00Z"}],
        "downtime": [{"workCenter": "L1", "reason": "breakdown", "minutes": 90}, {"workCenter": "L2", "reason": "changeover", "minutes": 30}],
    }
    r = ops.post("/v1/analytics", json=body, headers=auth).json()
    s = r["supplierPerformance"][0]
    assert s["onTimePct"] == 50.0 and s["fillRatePct"] == 75.0 and s["rejectionPct"] == 3.3
    assert r["inventoryAging"]["0-30"]["qty"] == 10 and r["inventoryAging"]["90+"]["qty"] == 5
    assert r["productionYield"]["overallPct"] == 97.5
    assert r["orderFulfilment"]["fillRatePct"] == 75.0 and r["orderFulfilment"]["avgHoursToShip"] == 12.0
    assert r["downtime"]["totalMinutes"] == 120.0 and r["downtime"]["byWorkCenter"][0]["workCenter"] == "L1"


def test_empty_analytics_has_no_division_errors(ops, auth):
    r = ops.post("/v1/analytics", json={}, headers=auth)
    assert r.status_code == 200 and r.json()["productionYield"]["overallPct"] is None


def test_supplier_order_is_idempotent_and_outage_is_503(providers, auth):
    body = {"idempotencyKey": "po-key-0001", "supplierCode": "SUP-1", "poNumber": "PO-1", "lines": [{"sku": "A", "qty": 5}]}
    a = providers.post("/v1/supplier/orders", json=body, headers=auth).json()
    b = providers.post("/v1/supplier/orders", json=body, headers=auth).json()
    assert a == b and a["status"] == "accepted"
    down = providers.post("/v1/supplier/orders", json={**body, "supplierCode": "SUP-DOWN", "idempotencyKey": "po-key-0002"}, headers=auth)
    assert down.status_code == 503 and down.json()["error"]["code"] == "SUPPLIER_UNAVAILABLE"


def test_shipments_are_idempotent_and_down_carrier_is_not_recorded(providers, auth):
    body = {"idempotencyKey": "dsp-key-0001", "carrier": "sandbox-express", "reference": "DSP-1"}
    a = providers.post("/v1/shipments", json=body, headers=auth).json()
    assert providers.post("/v1/shipments", json=body, headers=auth).json() == a
    assert providers.get("/v1/shipments/dsp-key-0001", headers=auth).json()["trackingNo"] == a["trackingNo"]
    assert providers.post("/v1/shipments", json={**body, "idempotencyKey": "dsp-key-0002", "carrier": "sandbox-down"}, headers=auth).status_code == 503
    assert providers.get("/v1/shipments/dsp-key-0002", headers=auth).status_code == 404
