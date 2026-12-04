import { describe, expect, it } from 'vitest';
import { insertCallDecision } from '../src/services/conversation-capture.js';

describe('conversation decision capture', () => {
  it('inserts an idempotent structured decision with provenance', async () => {
    let receivedSql = '';
    let receivedParams: unknown[] = [];

    const database = {
      query: async (sql: string, params: unknown[]) => {
        receivedSql = sql;
        receivedParams = params;
        return { rows: [], rowCount: 1 };
      }
    };

    await insertCallDecision(database as never, {
      callSid: 'CA123',
      turnSequence: 3,
      intent: 'service_request',
      urgency: 'high',
      nextQuestion: 'What is the address?',
      extractedFacts: { serviceCategory: 'plumbing' },
      missingFields: ['address'],
      suggestedAction: 'continue_collection',
      requiresHuman: false,
      confidence: 0.92,
      payload: { intent: 'service_request' },
      model: 'gpt-4o-mini',
      promptVersion: 'voice-turn-v1',
      latencyMs: 240,
      inputTokens: 100,
      outputTokens: 50,
      costEstimate: 0.0008
    });

    expect(receivedSql).toContain('ON CONFLICT (call_id, turn_sequence) DO NOTHING');
    expect(receivedSql).toContain('cost_estimate');
    expect(receivedParams).toEqual(expect.arrayContaining([
      'CA123', 3, 'service_request', 'high', 'What is the address?',
      0.92, 'gpt-4o-mini', 'voice-turn-v1', 240, 100, 50, 0.0008
    ]));
  });
});
