-- Calls have no company until Slice 2 adds per-company settings, so their outbox events can't have one either.
ALTER TABLE outbox_events ALTER COLUMN company_id DROP NOT NULL;

-- UNIQUE (company_id, idempotency_key) treats NULL companies as all different, so enforce it for them here.
CREATE UNIQUE INDEX IF NOT EXISTS outbox_events_no_company_idempotency_idx
  ON outbox_events (idempotency_key) WHERE company_id IS NULL;
