import { describe, expect, it } from 'vitest';
import { createCallMetrics, estimateCallCostUsd, summarizeCallMetrics } from '../src/services/call-metrics.js';

describe('call metrics', () => {
  it('averages timings and keeps the slowest reply', () => {
    const metrics = createCallMetrics(0);
    metrics.openaiMs.push(1000, 2000);
    metrics.responseMs.push(1500, 3500);
    metrics.confidences.push(0.9, 1);
    const summary = summarizeCallMetrics(metrics, 60_000);
    expect(summary.durationSeconds).toBe(60);
    expect(summary.turnCount).toBe(2);
    expect(summary.openaiLatencyMs).toBe(1500);
    expect(summary.responseLatencyMs).toBe(2500);
    expect(summary.maxResponseLatencyMs).toBe(3500);
    expect(summary.avgTranscriptionConfidence).toBeCloseTo(0.95);
    expect(summary.speechToTextLatencyMs).toBeNull();
  });

  it('estimates cost from call minutes, AI tokens and new speech characters', () => {
    const metrics = createCallMetrics(0);
    metrics.openaiInputTokens = 1_000_000;
    metrics.openaiOutputTokens = 1_000_000;
    metrics.ttsCharacters = 1000;
    // 0.75 + 4.50 for tokens, 0.03 for speech, one minute of 0.0058 + 0.0085 + 0.0044
    expect(estimateCallCostUsd(metrics, 60)).toBeCloseTo(5.2987, 4);
  });
});
