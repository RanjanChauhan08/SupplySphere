# Python services (FastAPI + Pydantic + pytest)

One image, three stateless apps (`APP=mrp_app|ops_app|providers_app`). Every endpoint needs a short-lived service JWT from the API; errors use `{error:{code,message}}`.

| App | Port | Assessment | Purpose |
|---|---|---|---|
| `mrp_app` | 8101 | A05 | `POST /v1/mrp`: baseline demand forecast (30-day shipments), net requirements (gross + reorder point - available - on order), capacity scaling, shortages with their arithmetic, purchase suggestions, and the assumptions used |
| `ops_app` | 8102 | A06 | `POST /v1/analytics`: supplier on-time and rejection rates, inventory ageing buckets with value, production yield, order fill rate and time to ship, downtime by work centre and reason |
| `providers_app` | 8103 | A08 | **Sandbox** `POST /v1/supplier/orders` (supplier code `SUP-DOWN` returns 503) and `POST /v1/shipments` (carrier `sandbox-down` returns 503 and is not recorded); idempotent by key |

Tests: `SERVICE_TOKEN_SECRET=<32+ chars> python -m pytest`. Benchmark and correctness check: `python evals/benchmark.py`.
