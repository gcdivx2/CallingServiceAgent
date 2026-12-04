import { describe, expect, it } from 'vitest';
import {
  conservativeTurnFallback,
  MalformedTurnDecisionError,
  validateTurnDecision
} from '../src/services/openai.js';

const validDecision = {
  intent: 'service_request',
  urgency: 'high',
  nextQuestion: 'What is the property address?',
  extractedFacts: {
    callerName: null,
    callerPhone: null,
    address: null,
    accessNotes: null,
    serviceCategory: 'plumbing',
    problemDescription: 'Burst pipe',
    callbackPreference: null,
    appointmentPreference: null,
    humanAssistanceRequested: false,
    confirmed: null
  },
  missingFields: ['address'],
  suggestedAction: 'continue_collection',
  suggestedState: 'identify_location',
  requiresHuman: false,
  confidence: 0.9
};

describe('OpenAI turn decision contract', () => {
  it('accepts and validates a complete decision', () => {
    expect(validateTurnDecision(validDecision)).toEqual(validDecision);
  });

  it('rejects unknown enum values', () => {
    expect(() => validateTurnDecision({ ...validDecision, urgency: 'severe' }))
      .toThrow(MalformedTurnDecisionError);
  });

  it('rejects confidence outside the accepted range', () => {
    expect(() => validateTurnDecision({ ...validDecision, confidence: 1.2 }))
      .toThrow(MalformedTurnDecisionError);
  });

  it('rejects malformed extracted facts', () => {
    expect(() => validateTurnDecision({
      ...validDecision,
      extractedFacts: { ...validDecision.extractedFacts, callerPhone: 123 }
    })).toThrow(MalformedTurnDecisionError);
  });

  it('returns a conservative fallback', () => {
    const fallback = conservativeTurnFallback();
    expect(fallback.intent).toBe('unknown');
    expect(fallback.requiresHuman).toBe(false);
    expect(fallback.confidence).toBe(0);
  });
});
