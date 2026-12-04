import type { Pool } from 'pg';

// shortcut: USD pay-as-you-go list prices checked 2026-12-04 on each provider's pricing page (gpt-5.4-mini, Deepgram
// Nova-2 streaming and Aura-2, Twilio inbound local voice plus Media Streams). Recheck before using costs for pricing decisions.
export const ASSUMED_RATES_USD = {
  openaiInputPerMillionTokens: 0.75,
  openaiOutputPerMillionTokens: 4.5,
  deepgramSpeechToTextPerMinute: 0.0058,
  deepgramTextToSpeechPerThousandCharacters: 0.03,
  twilioVoicePerMinute: 0.0085,
  twilioMediaStreamPerMinute: 0.0044
};

export type CallMetrics = {
  startedAt: number;
  speechToTextMs: number[];
  openaiMs: number[];
  textToSpeechMs: number[];
  responseMs: number[];
  confidences: number[];
  callerSpeakingSeconds: number;
  agentSpeakingSeconds: number;
  interruptions: number;
  openaiInputTokens: number;
  openaiOutputTokens: number;
  ttsCharacters: number;
};

export function createCallMetrics(startedAt = Date.now()): CallMetrics {
  return {
    startedAt,
    speechToTextMs: [],
    openaiMs: [],
    textToSpeechMs: [],
    responseMs: [],
    confidences: [],
    callerSpeakingSeconds: 0,
    agentSpeakingSeconds: 0,
    interruptions: 0,
    openaiInputTokens: 0,
    openaiOutputTokens: 0,
    ttsCharacters: 0
  };
}

const average = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const roundOrNull = (value: number | null) => (value === null ? null : Math.round(value));

export function estimateCallCostUsd(metrics: CallMetrics, durationSeconds: number): number {
  const rates = ASSUMED_RATES_USD;
  const minutes = durationSeconds / 60;
  // Deepgram bills for all streamed audio and Twilio for the whole call, not just speech.
  return (metrics.openaiInputTokens / 1e6) * rates.openaiInputPerMillionTokens
    + (metrics.openaiOutputTokens / 1e6) * rates.openaiOutputPerMillionTokens
    + minutes * rates.deepgramSpeechToTextPerMinute
    + (metrics.ttsCharacters / 1000) * rates.deepgramTextToSpeechPerThousandCharacters
    + minutes * (rates.twilioVoicePerMinute + rates.twilioMediaStreamPerMinute);
}

export function summarizeCallMetrics(metrics: CallMetrics, endedAt = Date.now()) {
  const durationSeconds = Math.max(0, (endedAt - metrics.startedAt) / 1000);
  return {
    durationSeconds: Math.round(durationSeconds),
    turnCount: metrics.openaiMs.length,
    callerSpeakingSeconds: Math.round(metrics.callerSpeakingSeconds),
    agentSpeakingSeconds: Math.round(metrics.agentSpeakingSeconds),
    interruptionCount: metrics.interruptions,
    avgTranscriptionConfidence: average(metrics.confidences),
    speechToTextLatencyMs: roundOrNull(average(metrics.speechToTextMs)),
    openaiLatencyMs: roundOrNull(average(metrics.openaiMs)),
    textToSpeechLatencyMs: roundOrNull(average(metrics.textToSpeechMs)),
    responseLatencyMs: roundOrNull(average(metrics.responseMs)),
    maxResponseLatencyMs: metrics.responseMs.length ? Math.round(Math.max(...metrics.responseMs)) : null,
    openaiInputTokens: metrics.openaiInputTokens,
    openaiOutputTokens: metrics.openaiOutputTokens,
    ttsCharacters: metrics.ttsCharacters,
    costEstimateUsd: Number(estimateCallCostUsd(metrics, durationSeconds).toFixed(5))
  };
}

export async function saveCallMetrics(database: Pool, callSid: string, summary: ReturnType<typeof summarizeCallMetrics>) {
  await database.query(`
    INSERT INTO call_metrics (
      call_id, duration_seconds, turn_count, caller_speaking_seconds, agent_speaking_seconds,
      interruption_count, avg_transcription_confidence, deepgram_latency_ms, openai_latency_ms,
      tts_latency_ms, response_latency_ms, max_response_latency_ms, openai_input_tokens,
      openai_output_tokens, tts_characters, cost_estimate_usd
    )
    SELECT id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
    FROM calls WHERE twilio_call_sid = $1
    ON CONFLICT (call_id) DO UPDATE SET
      duration_seconds = EXCLUDED.duration_seconds,
      turn_count = EXCLUDED.turn_count,
      caller_speaking_seconds = EXCLUDED.caller_speaking_seconds,
      agent_speaking_seconds = EXCLUDED.agent_speaking_seconds,
      interruption_count = EXCLUDED.interruption_count,
      avg_transcription_confidence = EXCLUDED.avg_transcription_confidence,
      deepgram_latency_ms = EXCLUDED.deepgram_latency_ms,
      openai_latency_ms = EXCLUDED.openai_latency_ms,
      tts_latency_ms = EXCLUDED.tts_latency_ms,
      response_latency_ms = EXCLUDED.response_latency_ms,
      max_response_latency_ms = EXCLUDED.max_response_latency_ms,
      openai_input_tokens = EXCLUDED.openai_input_tokens,
      openai_output_tokens = EXCLUDED.openai_output_tokens,
      tts_characters = EXCLUDED.tts_characters,
      cost_estimate_usd = EXCLUDED.cost_estimate_usd,
      updated_at = now()
  `, [
    callSid,
    summary.durationSeconds,
    summary.turnCount,
    summary.callerSpeakingSeconds,
    summary.agentSpeakingSeconds,
    summary.interruptionCount,
    summary.avgTranscriptionConfidence,
    summary.speechToTextLatencyMs,
    summary.openaiLatencyMs,
    summary.textToSpeechLatencyMs,
    summary.responseLatencyMs,
    summary.maxResponseLatencyMs,
    summary.openaiInputTokens,
    summary.openaiOutputTokens,
    summary.ttsCharacters,
    summary.costEstimateUsd
  ]);
}
