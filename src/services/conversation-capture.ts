import type { Pool } from 'pg';

export type CallCapture = {
  callSid: string;
  streamSid?: string;
  from?: string;
  to?: string;
  direction?: string;
  status?: string;
};

export type ExtractionCapture = {
  callSid: string;
  eventId: string;
  transcript: string;
  payload: Record<string, unknown>;
  model: string;
  promptVersion: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
};

export type TurnDecisionCapture = {
  callSid: string;
  turnSequence: number;
  intent: string;
  urgency: string;
  nextQuestion: string;
  extractedFacts: Record<string, unknown>;
  missingFields: string[];
  suggestedAction: string;
  requiresHuman: boolean;
  confidence: number;
  payload: Record<string, unknown>;
  model: string;
  promptVersion: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costEstimate?: number;
};

export async function upsertCapturedCall(database: Pool, capture: CallCapture) {
  const result = await database.query<{ id: string }>(`
    INSERT INTO calls (
      twilio_call_sid, twilio_stream_sid, from_e164, to_e164,
      direction, status, started_at, answered_at
    ) VALUES ($1, $2, $3, $4, $5, $6, now(), now())
    ON CONFLICT (twilio_call_sid) DO UPDATE SET
      twilio_stream_sid = COALESCE(EXCLUDED.twilio_stream_sid, calls.twilio_stream_sid),
      from_e164 = COALESCE(EXCLUDED.from_e164, calls.from_e164),
      to_e164 = COALESCE(EXCLUDED.to_e164, calls.to_e164),
      status = CASE
        WHEN calls.status = 'completed' THEN calls.status
        ELSE EXCLUDED.status
      END,
      updated_at = now()
    RETURNING id
  `, [
    capture.callSid,
    capture.streamSid ?? null,
    capture.from ?? null,
    capture.to ?? null,
    capture.direction ?? 'inbound',
    capture.status ?? 'in_progress'
  ]);

  return result.rows[0]?.id;
}

export async function insertCapturedTurn(
  database: Pool,
  callSid: string,
  text: string,
  sequence: number,
  confidence: number | undefined,
  providerRequestId?: string
) {
  await database.query(`
    INSERT INTO call_turns (
      call_id, speaker, text, confidence, sequence,
      provider, provider_request_id, metadata
    )
    SELECT id, 'caller', $2, $3, $4, 'deepgram', $5, '{}'::jsonb
    FROM calls
    WHERE twilio_call_sid = $1
    ON CONFLICT (call_id, sequence) DO UPDATE SET
      text = EXCLUDED.text,
      confidence = EXCLUDED.confidence,
      provider_request_id = COALESCE(EXCLUDED.provider_request_id, call_turns.provider_request_id)
  `, [callSid, text, confidence ?? null, sequence, providerRequestId ?? null]);
}

export async function insertCapturedExtraction(database: Pool, capture: ExtractionCapture) {
  await database.query(`
    INSERT INTO call_events (
      call_id, event_type, payload, confidence, source,
      idempotency_key, model, prompt_version, latency_ms,
      input_tokens, output_tokens
    )
    SELECT id, 'extraction', $2, NULL, 'openai', $3,
           $4, $5, $6, $7, $8
    FROM calls
    WHERE twilio_call_sid = $1
    ON CONFLICT (call_id, idempotency_key) DO NOTHING
  `, [
    capture.callSid,
    JSON.stringify(capture.payload),
    capture.eventId,
    capture.model,
    capture.promptVersion,
    capture.latencyMs,
    capture.inputTokens ?? null,
    capture.outputTokens ?? null
  ]);
}

export async function completeCapturedCall(
  database: Pool,
  callSid: string,
  summary?: string
) {
  await database.query(`
    UPDATE calls
    SET status = 'completed',
        ended_at = COALESCE(ended_at, now()),
        summary = COALESCE($2, summary),
        updated_at = now()
    WHERE twilio_call_sid = $1
  `, [callSid, summary ?? null]);
}

export async function insertCallDecision(database: Pool, capture: TurnDecisionCapture) {
  await database.query(`
    INSERT INTO call_decisions (
      call_id, turn_sequence, intent, urgency, next_question,
      extracted_facts, missing_fields, suggested_action, requires_human,
      confidence, payload, model, prompt_version, latency_ms,
      input_tokens, output_tokens, cost_estimate
    )
    SELECT id, $2, $3, $4, $5, $6::jsonb, $7, $8, $9,
           $10, $11::jsonb, $12, $13, $14, $15, $16, $17
    FROM calls
    WHERE twilio_call_sid = $1
    ON CONFLICT (call_id, turn_sequence) DO NOTHING
  `, [
    capture.callSid,
    capture.turnSequence,
    capture.intent,
    capture.urgency,
    capture.nextQuestion,
    JSON.stringify(capture.extractedFacts),
    capture.missingFields,
    capture.suggestedAction,
    capture.requiresHuman,
    capture.confidence,
    JSON.stringify(capture.payload),
    capture.model,
    capture.promptVersion,
    capture.latencyMs,
    capture.inputTokens ?? null,
    capture.outputTokens ?? null,
    capture.costEstimate ?? null
  ]);
}
