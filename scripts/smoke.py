"""End-to-end smoke test against a RUNNING stack (docker compose up). Walks the capstone path with real HTTP:
procurement creates a raw material and a product with a BOM -> PO approved -> goods received (a duplicate delivery note is refused) ->
planner releases a work order (reservation) -> production starts and completes -> quality passes the batch -> dispatch ships it ->
the ledger reconciles -> MRP runs -> the web login page answers.
Usage: python3 scripts/smoke.py [api_base] [web_base]   (defaults: http://localhost:4800 http://localhost:3800)"""
import json, sys, time, urllib.error, urllib.request, uuid

API = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:4800").rstrip("/") + "/api/v1"
WEB = (sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3800").rstrip("/")


def call(method, url, body=None, token=None):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def login(email):
    st, b = call("POST", f"{API}/auth/login", {"email": email, "password": "Password123!"})
    assert st == 200, (email, st, b)
    d = b["data"]
    if d.get("mfaRequired"):
        st, b = call("POST", f"{API}/auth/mfa/verify", {"challengeId": d["challengeId"], "code": d["devCode"]})
        d = b["data"]
    return d["accessToken"]


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


for _ in range(60):  # wait for readiness (migrations and seed run first)
    try:
        if call("GET", API.replace("/api/v1", "/ready"))[0] == 200:
            break
    except Exception:
        pass
    time.sleep(2)
else:
    check(False, "API became ready")
check(True, "API is ready")

proc, planner, wh, qi, fin = (login(f"{u}@supplysphere.test") for u in ("proc1", "planner1", "wh1", "qi1", "fin1"))
tag = uuid.uuid4().hex[:6].upper()
_, wl = call("GET", f"{API}/warehouses", token=wh)
wh_a = next(w["id"] for w in wl["data"] if w["code"] == "WH-A")
_, sl = call("GET", f"{API}/suppliers", token=proc)
acme = next(s["id"] for s in sl["data"] if s["code"] == "ACME")

# 1. master data: raw material, finished item, BOM
st, raw = call("POST", f"{API}/items", {"sku": f"SMK-RAW-{tag}", "name": "Smoke raw", "kind": "raw", "baseUnit": "kg", "unitCost": 10}, proc)
check(st == 201, "procurement creates a raw material")
st, fg = call("POST", f"{API}/items", {"sku": f"SMK-FG-{tag}", "name": "Smoke product", "kind": "finished", "baseUnit": "pcs", "unitCost": 50}, proc)
check(st == 201, "procurement creates a finished item")
st, bom = call("POST", f"{API}/boms", {"itemId": fg["data"]["id"], "outputQty": 1, "lines": [{"componentId": raw["data"]["id"], "qty": 2, "unit": "kg"}]}, planner)
check(st == 201, "planner drafts a BOM")
check(call("POST", f"{API}/boms/{bom['data']['id']}/activate", {}, planner)[0] == 200, "BOM validates and activates")

# 2. purchase and receive
st, po = call("POST", f"{API}/purchase-orders", {"supplierId": acme, "lines": [{"itemId": raw["data"]["id"], "qty": 100, "unit": "kg", "unitPrice": 10}]}, proc)
check(st == 201, "procurement raises a purchase order")
pid = po["data"]["id"]
check(call("POST", f"{API}/purchase-orders/{pid}/submit", {}, proc)[0] == 200 and call("POST", f"{API}/purchase-orders/{pid}/approve", {}, proc)[0] == 200, "PO is submitted and approved")
_, pod = call("GET", f"{API}/purchase-orders/{pid}", token=proc)
body = {"poId": pid, "deliveryNote": f"DN-{tag}", "warehouseId": wh_a, "lines": [{"poLineId": pod["data"]["lines"][0]["id"], "qty": 60, "unit": "kg"}]}
check(call("POST", f"{API}/goods-receipts", body, wh)[0] == 201, "warehouse receives the goods")
st, dup = call("POST", f"{API}/goods-receipts", body, wh)
check(st == 409 and dup["error"]["code"] == "DUPLICATE_RECEIPT", f"a duplicate delivery note is refused ({st} {dup})")

body2 = {**body, "deliveryNote": f"DN2-{tag}", "lines": [{**body["lines"][0], "qty": 40}]}
check(call("POST", f"{API}/goods-receipts", body2, wh)[0] == 201, "the balance is received on a second delivery note")

# 3. produce, inspect, dispatch
st, wo = call("POST", f"{API}/work-orders", {"itemId": fg["data"]["id"], "qty": 10, "warehouseId": wh_a}, planner)
check(st == 201, "planner creates a work order")
wid = wo["data"]["id"]
check(call("POST", f"{API}/work-orders/{wid}/release", {}, planner)[0] == 200, "release reserves the materials")
check(call("POST", f"{API}/work-orders/{wid}/start", {}, wh)[0] == 200, "production starts and consumes the reservation")
st, done = call("POST", f"{API}/work-orders/{wid}/complete", {"outputQty": 10}, wh)
check(st == 200, "output is received into quarantine")
_, insp = call("GET", f"{API}/inspections?status=pending&limit=100", token=qi)
mine = next(i for i in insp["data"] if i["batchId"] == done["data"]["outputBatchId"])
check(call("POST", f"{API}/inspections/{mine['id']}/decision", {"result": "passed"}, qi)[0] == 200, "quality passes the batch")
st, d = call("POST", f"{API}/dispatches", {"customer": "Smoke Customer", "warehouseId": wh_a, "lines": [{"itemId": fg["data"]["id"], "qty": 6}]}, wh)
check(st == 201 and call("POST", f"{API}/dispatches/{d['data']['id']}/ready", {}, wh)[0] == 200, "dispatch is created and ready")
st, shipped = call("POST", f"{API}/dispatches/{d['data']['id']}/ship", {}, wh)
check(st == 200 and shipped["data"]["status"] == "shipped", "dispatch ships")
_, trace = call("GET", f"{API}/batches/{done['data']['outputBatchId']}/trace", token=qi)
check(trace["data"]["dispatchedTo"][0]["customer"] == "Smoke Customer", "batch trace reaches the customer")

# 4. integrity and planning
_, rec = call("GET", f"{API}/stock/reconcile", token=fin)
check(rec["data"]["consistent"] is True, "stock balances equal the sum of the ledger")
st, plan = call("POST", f"{API}/planning/mrp", {"horizonDays": 14}, planner)
check(st == 200 and plan["data"]["assumptions"], "MRP runs and states its assumptions")
_, ov = call("GET", f"{API}/analytics/overview", token=fin)
check("supplierPerformance" in ov["data"], "analytics overview responds")
with urllib.request.urlopen(f"{WEB}/login", timeout=20) as r:
    check(r.status == 200 and b"SupplySphere" in r.read(), "web login page answers")
print("\nSmoke test passed.")
