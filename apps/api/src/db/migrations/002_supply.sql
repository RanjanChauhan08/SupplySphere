-- 002_supply: reference data, suppliers, purchasing, goods receipt, the stock ledger, BOMs, work orders, quality, dispatch.
-- Integrity is enforced here, not only in code: stock can never go negative (CHECK on stock_balances), the ledger is append-only,
-- one active BOM per item, one receipt per delivery note, one active reservation set per work order.

CREATE TABLE units (
  code      text PRIMARY KEY,
  dimension text NOT NULL CHECK (dimension IN ('mass', 'volume', 'count')),
  factor    numeric(18,6) NOT NULL CHECK (factor > 0)      -- multiplier to the dimension's reference unit (kg, l, pcs)
);
INSERT INTO units VALUES ('kg','mass',1), ('g','mass',0.001), ('t','mass',1000), ('l','volume',1), ('ml','volume',0.001), ('pcs','count',1), ('dozen','count',12), ('box','count',24);

CREATE TABLE warehouses (
  id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code   text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name   text NOT NULL,
  plant  text NOT NULL DEFAULT 'Plant-1',
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE bins (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  code         text NOT NULL,
  UNIQUE (warehouse_id, code)
);
-- Which warehouses a warehouse operator may work in (other roles are plant-wide).
CREATE TABLE user_warehouses (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  PRIMARY KEY (user_id, warehouse_id)
);

CREATE TABLE suppliers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email      citext,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  user_id    uuid UNIQUE REFERENCES users(id),             -- supplier-portal login
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                text NOT NULL UNIQUE CHECK (sku ~ '^[A-Z0-9-]{2,30}$'),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind               text NOT NULL CHECK (kind IN ('raw', 'finished')),
  base_unit          text NOT NULL REFERENCES units(code),
  unit_cost          numeric(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),   -- per base unit
  reorder_point      numeric(18,4) NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  lead_time_days     integer NOT NULL DEFAULT 0 CHECK (lead_time_days BETWEEN 0 AND 365),
  inspect_on_receipt boolean NOT NULL DEFAULT false,
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- Purchasing -----------------------------------------------------------------------------------------------------
CREATE TABLE purchase_orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           text NOT NULL UNIQUE,
  supplier_id      uuid NOT NULL REFERENCES suppliers(id),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'partially_received', 'received', 'cancelled')),
  total            numeric(16,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  created_by       uuid NOT NULL REFERENCES users(id),
  approved_by      uuid REFERENCES users(id),
  approved_at      timestamptz,
  supplier_ref     text,                                   -- confirmation from the supplier API
  supplier_ack_at  timestamptz,
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX purchase_orders_supplier_idx ON purchase_orders (supplier_id, created_at DESC);
CREATE TABLE po_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id         uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  line_no       integer NOT NULL CHECK (line_no > 0),
  item_id       uuid NOT NULL REFERENCES items(id),
  qty           numeric(18,4) NOT NULL CHECK (qty > 0),
  unit          text NOT NULL REFERENCES units(code),
  qty_base      numeric(18,4) NOT NULL CHECK (qty_base > 0),
  unit_price    numeric(14,2) NOT NULL CHECK (unit_price >= 0),        -- per ordered unit
  received_base numeric(18,4) NOT NULL DEFAULT 0 CHECK (received_base >= 0),
  expected_date date,
  UNIQUE (po_id, line_no)
);

CREATE TABLE batches (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id        uuid NOT NULL REFERENCES items(id),
  batch_no       text NOT NULL CHECK (batch_no ~ '^[A-Za-z0-9._-]{1,40}$'),
  source         text NOT NULL CHECK (source IN ('receipt', 'production', 'adjustment')),
  supplier_id    uuid REFERENCES suppliers(id),
  work_order_id  uuid,                                      -- production batches (FK added below)
  quality_status text NOT NULL DEFAULT 'quarantine' CHECK (quality_status IN ('quarantine', 'released', 'held', 'rejected')),
  hold_reason    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, batch_no)
);

CREATE TABLE goods_receipts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id         uuid NOT NULL REFERENCES purchase_orders(id),
  delivery_note text NOT NULL CHECK (length(delivery_note) BETWEEN 1 AND 60),
  warehouse_id  uuid NOT NULL REFERENCES warehouses(id),
  received_by   uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (po_id, delivery_note)                              -- a repeated delivery note can never post stock twice
);
CREATE TABLE goods_receipt_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id  uuid NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  po_line_id  uuid NOT NULL REFERENCES po_lines(id),
  item_id     uuid NOT NULL REFERENCES items(id),
  qty_base    numeric(18,4) NOT NULL CHECK (qty_base > 0),
  batch_id    uuid NOT NULL REFERENCES batches(id)
);

-- Stock -------------------------------------------------------------------------------------------------------------
-- The ledger is the append-only history; stock_balances is the running total per (item, warehouse, batch). Both are written in
-- the same transaction by one function (postStock). The CHECK on balances makes negative stock impossible even if code is wrong.
CREATE TABLE stock_ledger (
  id           bigserial PRIMARY KEY,
  item_id      uuid NOT NULL REFERENCES items(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  batch_id     uuid NOT NULL REFERENCES batches(id),
  qty_delta    numeric(18,4) NOT NULL CHECK (qty_delta <> 0),
  kind         text NOT NULL CHECK (kind IN ('receipt', 'issue', 'output', 'adjustment', 'dispatch', 'opening')),
  ref_type     text,
  ref_id       text,
  note         text,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_ledger_item_idx ON stock_ledger (item_id, id DESC);
CREATE INDEX stock_ledger_ref_idx ON stock_ledger (ref_type, ref_id);
CREATE TRIGGER stock_ledger_append_only BEFORE UPDATE OR DELETE ON stock_ledger FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER stock_ledger_no_truncate BEFORE TRUNCATE ON stock_ledger FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE TABLE stock_balances (
  item_id      uuid NOT NULL REFERENCES items(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  batch_id     uuid NOT NULL REFERENCES batches(id),
  qty          numeric(18,4) NOT NULL CHECK (qty >= 0),
  PRIMARY KEY (item_id, warehouse_id, batch_id)
);
CREATE INDEX stock_balances_wh_idx ON stock_balances (warehouse_id, item_id);

CREATE TABLE stock_adjustments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id      uuid NOT NULL REFERENCES items(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  batch_id     uuid NOT NULL REFERENCES batches(id),
  qty_delta    numeric(18,4) NOT NULL CHECK (qty_delta <> 0),
  value        numeric(16,2) NOT NULL CHECK (value >= 0),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL REFERENCES users(id),
  decided_by   uuid REFERENCES users(id),
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Bill of materials ---------------------------------------------------------------------------------------------------
CREATE TABLE boms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id    uuid NOT NULL REFERENCES items(id),
  version    integer NOT NULL CHECK (version > 0),
  status     text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  output_qty numeric(18,4) NOT NULL CHECK (output_qty > 0),      -- finished quantity (base unit) that one run of the BOM makes
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version)
);
CREATE UNIQUE INDEX boms_one_active ON boms (item_id) WHERE status = 'active';
CREATE TABLE bom_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_id       uuid NOT NULL REFERENCES boms(id) ON DELETE CASCADE,
  component_id uuid NOT NULL REFERENCES items(id),
  qty          numeric(18,4) NOT NULL CHECK (qty > 0),
  unit         text NOT NULL REFERENCES units(code),
  scrap_pct    numeric(5,2) NOT NULL DEFAULT 0 CHECK (scrap_pct BETWEEN 0 AND 50),
  UNIQUE (bom_id, component_id)
);

-- Production --------------------------------------------------------------------------------------------------------
CREATE TABLE work_orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          text NOT NULL UNIQUE,
  item_id         uuid NOT NULL REFERENCES items(id),
  bom_id          uuid NOT NULL REFERENCES boms(id),         -- the BOM version is frozen at creation
  qty             numeric(18,4) NOT NULL CHECK (qty > 0),
  warehouse_id    uuid NOT NULL REFERENCES warehouses(id),
  status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'released', 'in_progress', 'completed', 'cancelled')),
  due_date        date,
  output_batch_id uuid REFERENCES batches(id),
  output_qty      numeric(18,4),
  created_by      uuid NOT NULL REFERENCES users(id),
  started_at      timestamptz,
  completed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE batches ADD CONSTRAINT batches_work_order_fk FOREIGN KEY (work_order_id) REFERENCES work_orders(id);
CREATE TABLE material_reservations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES work_orders(id),
  item_id       uuid NOT NULL REFERENCES items(id),
  warehouse_id  uuid NOT NULL REFERENCES warehouses(id),
  qty           numeric(18,4) NOT NULL CHECK (qty > 0),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'released')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX reservations_one_per_wo_item ON material_reservations (work_order_id, item_id) WHERE status = 'active';
CREATE INDEX reservations_active_idx ON material_reservations (item_id, warehouse_id) WHERE status = 'active';
-- What was really consumed, by batch: the backbone of traceability.
CREATE TABLE wo_consumptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES work_orders(id),
  item_id       uuid NOT NULL REFERENCES items(id),
  batch_id      uuid NOT NULL REFERENCES batches(id),
  warehouse_id  uuid NOT NULL REFERENCES warehouses(id),
  qty           numeric(18,4) NOT NULL CHECK (qty > 0)
);
CREATE INDEX wo_consumptions_batch_idx ON wo_consumptions (batch_id);
CREATE INDEX wo_consumptions_wo_idx ON wo_consumptions (work_order_id);

CREATE TABLE downtime_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_center text NOT NULL CHECK (length(work_center) BETWEEN 1 AND 40),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 1 AND 80),
  minutes     numeric(10,1) NOT NULL CHECK (minutes > 0 AND minutes <= 1440),
  recorded_by uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Quality ---------------------------------------------------------------------------------------------------------------
CREATE TABLE inspections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id     uuid NOT NULL REFERENCES batches(id),
  kind         text NOT NULL CHECK (kind IN ('incoming', 'final')),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'passed', 'failed')),
  notes        text,
  inspector_id uuid REFERENCES users(id),
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inspections_one_pending ON inspections (batch_id) WHERE status = 'pending';

-- Dispatch --------------------------------------------------------------------------------------------------------------
CREATE TABLE dispatches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          text NOT NULL UNIQUE,
  customer        text NOT NULL CHECK (length(customer) BETWEEN 1 AND 120),
  warehouse_id    uuid NOT NULL REFERENCES warehouses(id),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'shipped', 'cancelled')),
  carrier         text NOT NULL DEFAULT 'sandbox-express',
  shipment_status text NOT NULL DEFAULT 'none' CHECK (shipment_status IN ('none', 'pending', 'booked')),
  tracking_no     text,
  created_by      uuid NOT NULL REFERENCES users(id),
  shipped_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dispatch_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id uuid NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
  item_id     uuid NOT NULL REFERENCES items(id),
  qty         numeric(18,4) NOT NULL CHECK (qty > 0),
  UNIQUE (dispatch_id, item_id)
);
CREATE TABLE dispatch_allocations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id uuid NOT NULL REFERENCES dispatches(id) ON DELETE CASCADE,
  item_id     uuid NOT NULL REFERENCES items(id),
  batch_id    uuid NOT NULL REFERENCES batches(id),
  qty         numeric(18,4) NOT NULL CHECK (qty > 0)
);
CREATE INDEX dispatch_allocations_batch_idx ON dispatch_allocations (batch_id);

-- Shared plumbing (outbox, failed jobs, notifications) -------------------------------------------------------------------
CREATE TABLE outbox_events (
  id            bigserial PRIMARY KEY,
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX outbox_events_pending_idx ON outbox_events (id) WHERE dispatched_at IS NULL;
CREATE TABLE failed_jobs (
  id        bigserial PRIMARY KEY,
  queue     text NOT NULL,
  job_name  text NOT NULL,
  job_id    text,
  data      jsonb NOT NULL,
  error     text NOT NULL,
  attempts  integer NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  retried_at timestamptz,
  UNIQUE (queue, job_id)
);
CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  channel     text NOT NULL DEFAULT 'email',
  template    text NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  dedupe_key  text NOT NULL UNIQUE,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts    integer NOT NULL DEFAULT 0,
  provider_message_id text,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz
);

CREATE SEQUENCE document_seq START 1000;                    -- human-readable numbers (PO-1001, WO-1002, DSP-1003)
