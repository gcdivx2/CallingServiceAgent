CREATE TABLE IF NOT EXISTS conversation_states (
  call_id UUID PRIMARY KEY REFERENCES calls(id) ON DELETE CASCADE,
  company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'greeted',
  facts JSONB NOT NULL DEFAULT '{}'::jsonb,
  missing_fields TEXT[] NOT NULL DEFAULT '{}',
  last_agent_question TEXT,
  awaiting_field TEXT,
  turn_count INTEGER NOT NULL DEFAULT 0,
  prompt_version TEXT NOT NULL,
  model TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS call_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  turn_sequence INTEGER NOT NULL,
  intent TEXT,
  urgency TEXT,
  next_question TEXT,
  extracted_facts JSONB NOT NULL DEFAULT '{}'::jsonb,
  missing_fields TEXT[] NOT NULL DEFAULT '{}',
  suggested_action TEXT,
  requires_human BOOLEAN NOT NULL DEFAULT false,
  confidence NUMERIC,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  model TEXT,
  prompt_version TEXT,
  latency_ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (call_id, turn_sequence)
);

CREATE INDEX IF NOT EXISTS conversation_states_company_idx
  ON conversation_states(company_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS call_decisions_call_created_idx
  ON call_decisions(call_id, created_at);
