"""Generates apps/api/openapi.yaml and docs/SupplySphere.postman_collection.json from one route table, so the two never drift apart.
Run: python docs/tools/gen_api_docs.py"""
import json, pathlib, textwrap

PO, PL, WH, PR, QI, FI = "procurement", "planner", "warehouse", "procurement", "quality", "finance"
R = [  # method, path, tag, summary, who, body-example (None = none), notable errors
 ("POST", "/auth/login", "Auth", "Sign in (finance officers get an MFA challenge)", "anyone", {"email": "proc1@supplysphere.test", "password": "Password123!"}, "401"),
 ("GET", "/me", "Auth", "Current user", "any signed-in user", None, "401"),
 ("GET", "/audit", "Audit", "Audit trail (?entityType)", "finance", None, "403"),
 ("POST", "/jobs/{name}/run", "Jobs", "Run low-stock-scan, release-orphan-reservations or retry-shipments now", "finance", {}, "403"),
 ("GET", "/warehouses", "Master data", "Warehouses (operators see only their assigned ones)", "any signed-in user", None, "401"),
 ("GET", "/units", "Master data", "Units with dimension and factor", "any signed-in user", None, "401"),
 ("GET", "/units/convert", "Master data", "Convert a quantity (?qty&from&to). Mass to volume is refused", "any signed-in user", None, "422 UNIT_MISMATCH"),
 ("GET", "/suppliers", "Suppliers", "Suppliers (?q)", "internal roles", None, "403"),
 ("POST", "/suppliers", "Suppliers", "Create a supplier", "procurement", {"code": "NEWCO", "name": "NewCo Ltd", "email": "orders@newco.test"}, "409 DUPLICATE"),
 ("POST", "/suppliers/{id}/suspend", "Suppliers", "Suspend a supplier (no new POs)", "procurement", {}, "404"),
 ("POST", "/suppliers/{id}/activate", "Suppliers", "Re-activate a supplier", "procurement", {}, "404"),
 ("GET", "/items", "Items", "Items with released stock (?q&kind)", "internal roles", None, "403"),
 ("GET", "/items/{id}", "Items", "Item detail", "internal roles", None, "404"),
 ("POST", "/items", "Items", "Create an item", "procurement", {"sku": "NUT-M8", "name": "Nut M8", "kind": "raw", "baseUnit": "pcs", "unitCost": 1.5}, "409 DUPLICATE_SKU"),
 ("PATCH", "/items/{id}", "Items", "Edit an item (unknown fields rejected)", "procurement", {"reorderPoint": 100}, "404"),
 ("POST", "/imports/items", "Import/export", "Import items from CSV text; all-or-nothing with per-row errors", "procurement", {"csv": "sku,name,kind,baseUnit,unitCost\\nNUT-M10,Nut M10,raw,pcs,2"}, "422 IMPORT_ERRORS"),
 ("GET", "/exports/stock.csv", "Import/export", "Stock as CSV (formula injection neutralised)", "inventory roles", None, "403"),
 ("GET", "/purchase-orders", "Purchasing", "Purchase orders (?status; suppliers see only their own)", "procurement / supplier / finance", None, "403"),
 ("GET", "/purchase-orders/{id}", "Purchasing", "PO with lines and receipts (foreign POs are 404)", "procurement / supplier", None, "404"),
 ("POST", "/purchase-orders", "Purchasing", "Create a draft PO. Needs an Idempotency-Key", "procurement", {"supplierId": "<supplier id>", "lines": [{"itemId": "<item id>", "qty": 100, "unit": "kg", "unitPrice": 12}]}, "422"),
 ("POST", "/purchase-orders/{id}/submit", "Purchasing", "Submit for approval", "procurement", {}, "409 INVALID_TRANSITION"),
 ("POST", "/purchase-orders/{id}/approve", "Purchasing", "Approve. Totals above the limit need finance", "procurement / finance", {}, "403 APPROVAL_LIMIT_EXCEEDED"),
 ("POST", "/purchase-orders/{id}/cancel", "Purchasing", "Cancel (not after receipts)", "procurement", {}, "409"),
 ("POST", "/purchase-orders/{id}/close", "Purchasing", "Close a part-received PO", "procurement", {}, "409"),
 ("POST", "/purchase-orders/{id}/acknowledge", "Purchasing", "Supplier acknowledges its own PO", "supplier", {"supplierRef": "ACME-1042"}, "404"),
 ("POST", "/purchase-orders/{id}/notify-supplier", "Purchasing", "Re-send the supplier notification (idempotent)", "procurement", {}, "409"),
 ("GET", "/goods-receipts", "Receiving", "Goods receipts", "warehouse / procurement / finance", None, "403"),
 ("POST", "/goods-receipts", "Receiving", "Receive goods against a PO. Duplicate delivery notes are refused; over-receipt beyond tolerance is refused. Needs an Idempotency-Key", "warehouse", {"poId": "<po id>", "deliveryNote": "DN-1001", "warehouseId": "<warehouse id>", "lines": [{"poLineId": "<line id>", "qty": 50, "unit": "kg"}]}, "409 DUPLICATE_RECEIPT, 422 OVER_RECEIPT"),
 ("GET", "/stock", "Stock", "On hand, reserved and available per item and warehouse", "inventory roles", None, "403"),
 ("GET", "/stock/ledger", "Stock", "Append-only movement ledger (?itemId&warehouseId&beforeId)", "inventory roles", None, "403"),
 ("GET", "/stock/reconcile", "Stock", "Compare balances with the ledger sum; lists mismatches", "inventory roles", None, "403"),
 ("GET", "/batches", "Quality", "Batches (?status&itemId)", "quality / warehouse / planner / finance", None, "403"),
 ("GET", "/batches/{id}/trace", "Quality", "Two-way traceability: supplier receipt, work orders consumed in, dispatches out", "quality / finance", None, "404"),
 ("POST", "/batches/{id}/hold", "Quality", "Hold a released batch (reason required)", "quality", {"reason": "Customer complaint"}, "409 INVALID_TRANSITION"),
 ("POST", "/batches/{id}/release", "Quality", "Release a held batch", "quality", {}, "409"),
 ("POST", "/batches/{id}/reject", "Quality", "Reject a held batch (reason required)", "quality", {"reason": "Failed re-test"}, "409"),
 ("GET", "/stock-adjustments", "Stock", "Adjustments", "warehouse / finance", None, "403"),
 ("POST", "/stock-adjustments", "Stock", "Request an adjustment; small ones apply at once, large ones wait for finance", "warehouse", {"itemId": "<item id>", "warehouseId": "<warehouse id>", "batchId": "<batch id>", "qtyDelta": -2, "reason": "Damaged in handling"}, "422"),
 ("POST", "/stock-adjustments/{id}/approve", "Stock", "Approve (never your own request); stock is re-checked", "finance", {}, "403 SELF_APPROVAL, 409 INSUFFICIENT_STOCK"),
 ("POST", "/stock-adjustments/{id}/reject", "Stock", "Reject an adjustment", "finance", {}, "409"),
 ("GET", "/boms", "Production", "Bills of material", "planner / others read", None, "403"),
 ("GET", "/boms/{id}", "Production", "BOM with lines", "planner", None, "404"),
 ("GET", "/boms/{id}/requirements", "Production", "Component requirements for a quantity (?qty), scrap included, rounded up", "planner", None, "404"),
 ("POST", "/boms", "Production", "Draft a BOM", "planner", {"itemId": "<item id>", "outputQty": 1, "lines": [{"componentId": "<item id>", "qty": 2, "unit": "kg", "scrapPct": 1}]}, "422"),
 ("POST", "/boms/{id}/validate", "Production", "Validate: no cycles, units compatible, components exist", "planner", {}, "422 BOM_INVALID"),
 ("POST", "/boms/{id}/activate", "Production", "Activate (one active BOM per item)", "planner", {}, "422 BOM_INVALID"),
 ("GET", "/work-orders", "Production", "Work orders (?status)", "planner / warehouse / quality / finance", None, "403"),
 ("GET", "/work-orders/{id}", "Production", "Work order with reservations and consumption", "planner", None, "404"),
 ("POST", "/work-orders", "Production", "Create a planned work order (freezes the BOM). Needs an Idempotency-Key", "planner", {"itemId": "<item id>", "qty": 10, "warehouseId": "<warehouse id>"}, "422 NO_ACTIVE_BOM"),
 ("POST", "/work-orders/{id}/release", "Production", "Reserve ALL materials or none; competing orders cannot over-allocate", "planner", {}, "409 INSUFFICIENT_STOCK"),
 ("POST", "/work-orders/{id}/cancel", "Production", "Cancel from planned or released; reservations are returned", "planner", {}, "409"),
 ("POST", "/work-orders/{id}/start", "Production", "Issue materials FIFO from the reservation", "planner / warehouse", {}, "409 RESERVED_STOCK_UNAVAILABLE"),
 ("POST", "/work-orders/{id}/complete", "Production", "Receive the output into quarantine and open a final inspection", "planner / warehouse", {"outputQty": 10}, "409"),
 ("GET", "/inspections", "Quality", "Inspections (?status)", "quality / others read", None, "403"),
 ("POST", "/inspections/{id}/decision", "Quality", "Pass releases the batch; fail rejects it", "quality", {"result": "passed", "notes": "Within tolerance"}, "409 ALREADY_DECIDED"),
 ("GET", "/dispatches", "Dispatch", "Dispatches", "warehouse / planner / finance / procurement", None, "403"),
 ("GET", "/dispatches/{id}", "Dispatch", "Dispatch with allocations and batches", "warehouse", None, "404"),
 ("POST", "/dispatches", "Dispatch", "Create a draft dispatch. Needs an Idempotency-Key", "warehouse", {"customer": "Globex", "warehouseId": "<warehouse id>", "lines": [{"itemId": "<item id>", "qty": 5}]}, "422"),
 ("POST", "/dispatches/{id}/ready", "Dispatch", "Check released stock and mark ready", "warehouse", {}, "409 INSUFFICIENT_STOCK"),
 ("POST", "/dispatches/{id}/ship", "Dispatch", "Ship FIFO, post the ledger, queue the carrier booking (retried if the carrier is down)", "warehouse", {}, "409"),
 ("POST", "/dispatches/{id}/cancel", "Dispatch", "Cancel before shipping", "warehouse", {}, "409"),
 ("POST", "/planning/mrp", "Planning", "Run MRP via the Python planner: shortages with explanations, suggestions, assumptions", "planner / finance", {"horizonDays": 14, "capacityUnitsPerDay": 0}, "503 SERVICE_UNAVAILABLE"),
 ("GET", "/analytics/overview", "Analytics", "KPIs plus supplier performance, ageing, yield, fulfilment, downtime", "planner / procurement / finance", None, "403"),
 ("POST", "/downtime", "Analytics", "Record downtime for a work centre", "planner / warehouse", {"workCenter": "Press-1", "reason": "Tool change", "minutes": 25}, "422"),
 ("POST", "/scan", "Scan", "Resolve ITEM:, BATCH:, WH: or WO: codes", "warehouse / quality / planner", {"code": "ITEM:STEEL-ROD"}, "422 BAD_CODE"),
]
IDEM = ("/purchase-orders", "/goods-receipts", "/work-orders", "/dispatches")

def yaml_str(s): return json.dumps(s)
out = ["openapi: 3.0.3", "info:", "  title: SupplySphere API", "  version: 1.0.0",
       "  description: Suppliers, purchase orders, goods receipt, stock ledger, BOMs, work orders, reservations, quality, dispatch, MRP and analytics (synthetic data; supplier and carrier integrations are sandboxes)",
       "servers:", "  - url: http://localhost:4800/api/v1", "components:", "  securitySchemes:", "    bearer: { type: http, scheme: bearer, bearerFormat: JWT }",
       "  schemas:", "    Error:", "      type: object", "      properties:", "        error: { type: object, properties: { code: {type: string}, message: {type: string}, requestId: {type: string}, fields: {type: object} } }",
       "security: [ { bearer: [] } ]", "paths:"]
paths = {}
for m, p, tag, summ, who, body, errs in R: paths.setdefault(p, []).append((m, tag, summ, who, body, errs))
for p, ops in paths.items():
    out.append(f"  {p}:")
    for m, tag, summ, who, body, errs in ops:
        out.append(f"    {m.lower()}:")
        out.append(f"      tags: [{tag}]")
        out.append(f"      summary: {yaml_str(summ)}")
        out.append(f"      description: {yaml_str('Allowed: ' + who + '. Notable errors: ' + errs + '.')}")
        if p == "/auth/login": out.append("      security: []")
        params = [x[1:-1] for x in p.split("/") if x.startswith("{")]
        if params:
            out.append("      parameters:")
            for n in params: out.append(f"        - {{ name: {n}, in: path, required: true, schema: {{ type: string }} }}")
        if m == "POST" and p in IDEM:
            out.append("      parameters:" if not params else "")
            out.append("        - { name: Idempotency-Key, in: header, required: false, schema: { type: string, minLength: 8, maxLength: 100 } }")
        if body is not None:
            out.append("      requestBody:"); out.append("        content:"); out.append("          application/json:")
            out.append(f"            example: {json.dumps(body)}")
        out.append("      responses:")
        out.append("        '200': { description: OK }")
        out.append("        '4XX': { description: Error, content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } } }")
out = [l for l in out if l != ""]
pathlib.Path("apps/api/openapi.yaml").write_text("\n".join(out) + "\n")

items = []
for m, p, tag, summ, who, body, errs in R:
    h = [{"key": "Authorization", "value": "Bearer {{token}}"}] + ([{"key": "Idempotency-Key", "value": "{{$guid}}"}] if p in IDEM else [])
    path = [s.replace("{", ":").replace("}", "") for s in p.strip("/").split("/")]
    it = {"name": f"{m} {p}", "request": {"method": m, "header": h, "url": {"raw": "{{baseUrl}}" + p, "host": ["{{baseUrl}}"], "path": path}, "description": f"{summ}. Allowed: {who}. Errors: {errs}."}}
    if body is not None: it["request"]["body"] = {"mode": "raw", "raw": json.dumps(body, indent=2), "options": {"raw": {"language": "json"}}}
    items.append(it)
col = {"info": {"name": "SupplySphere API", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"}, "variable": [{"key": "baseUrl", "value": "http://localhost:4800/api/v1"}, {"key": "token", "value": ""}], "item": items}
pathlib.Path("docs/SupplySphere.postman_collection.json").write_text(json.dumps(col, indent=2))
print(len(R), "routes documented")
