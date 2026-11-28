CREATE TABLE IF NOT EXISTS conversation_state_turns (
  call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  turn_sequence INTEGER NOT NULL,
  state_before TEXT NOT NULL,
  state_after TEXT,
  proposal JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, turn_sequence)
);

CREATE INDEX IF NOT EXISTS conversation_state_turns_call_idx
  ON conversation_state_turns(call_id, turn_sequence);

ALTER TABLE call_decisions
  ADD COLUMN IF NOT EXISTS cost_estimate NUMERIC;
