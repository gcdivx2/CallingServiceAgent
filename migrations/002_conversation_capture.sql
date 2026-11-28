ALTER TABLE calls
  ADD COLUMN IF NOT EXISTS recording_sid TEXT,
  ADD COLUMN IF NOT EXISTS recording_url TEXT,
  ADD COLUMN IF NOT EXISTS recording_duration_seconds INTEGER,
  ADD COLUMN IF NOT EXISTS agent_prompt_version TEXT,
  ADD COLUMN IF NOT EXISTS deepgram_model TEXT,
  ADD COLUMN IF NOT EXISTS deepgram_request_id TEXT;

ALTER TABLE call_turns
  ADD COLUMN IF NOT EXISTS provider TEXT,
  ADD COLUMN IF NOT EXISTS provider_request_id TEXT,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE call_events
  ADD COLUMN IF NOT EXISTS model TEXT,
  ADD COLUMN IF NOT EXISTS prompt_version TEXT,
  ADD COLUMN IF NOT EXISTS latency_ms INTEGER,
  ADD COLUMN IF NOT EXISTS input_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS output_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS cost_estimate NUMERIC,
  ADD COLUMN IF NOT EXISTS corrected BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS call_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL UNIQUE REFERENCES calls(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL,
  converted_to_service_request BOOLEAN NOT NULL DEFAULT false,
  appointment_offered BOOLEAN NOT NULL DEFAULT false,
  appointment_confirmed BOOLEAN NOT NULL DEFAULT false,
  escalated_to_human BOOLEAN NOT NULL DEFAULT false,
  callback_requested BOOLEAN NOT NULL DEFAULT false,
  caller_abandoned BOOLEAN NOT NULL DEFAULT false,
  human_outcome TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS call_metrics (
  call_id UUID PRIMARY KEY REFERENCES calls(id) ON DELETE CASCADE,
  duration_seconds INTEGER,
  agent_speaking_seconds INTEGER,
  caller_speaking_seconds INTEGER,
  silence_seconds INTEGER,
  interruption_count INTEGER NOT NULL DEFAULT 0,
  avg_transcription_confidence NUMERIC,
  deepgram_latency_ms INTEGER,
  openai_latency_ms INTEGER,
  response_latency_ms INTEGER,
  media_packet_loss_percent NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS call_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  call_event_id UUID REFERENCES call_events(id) ON DELETE SET NULL,
  field_name TEXT,
  original_value JSONB,
  corrected_value JSONB,
  reason TEXT,
  reviewer TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS call_corrections_call_idx ON call_corrections(call_id, created_at);
CREATE INDEX IF NOT EXISTS call_outcomes_outcome_idx ON call_outcomes(outcome, created_at);
