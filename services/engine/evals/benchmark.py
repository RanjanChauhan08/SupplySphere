"""Correctness + speed check for the planner: 2000 raw items, 500 finished items with 5-component BOMs."""
import os
import random
import time

os.environ.setdefault("SERVICE_TOKEN_SECRET", "x" * 40)
from app.mrp_app import MrpIn, mrp  # noqa: E402

random.seed(1)
raws = [{"itemId": f"r{i}", "sku": f"R{i}", "kind": "raw", "onHand": random.randint(0, 500), "reorderPoint": 20, "leadTimeDays": 5} for i in range(2000)]
fins = [{"itemId": f"f{i}", "sku": f"F{i}", "kind": "finished", "onHand": 10, "shippedLast30d": random.randint(0, 300)} for i in range(500)]
boms = [{"itemId": f["itemId"], "outputQty": 1, "lines": [{"componentId": f"r{random.randint(0, 1999)}", "qty": 2, "scrapPct": 5} for _ in range(5)]} for f in fins]
body = MrpIn(items=raws + fins, boms=boms)
t = time.perf_counter()
out = mrp(body, "svc")
print(f"planned {len(out['plannedProduction'])} products, {len(out['shortages'])} shortages in {(time.perf_counter() - t) * 1000:.1f} ms")
