ALTER TABLE call_metrics
  ADD COLUMN IF NOT EXISTS turn_count INTEGER,
  ADD COLUMN IF NOT EXISTS tts_latency_ms INTEGER,
  ADD COLUMN IF NOT EXISTS max_response_latency_ms INTEGER,
  ADD COLUMN IF NOT EXISTS openai_input_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS openai_output_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS tts_characters INTEGER,
  ADD COLUMN IF NOT EXISTS cost_estimate_usd NUMERIC(10, 5);
