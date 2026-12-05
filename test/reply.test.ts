import { describe, expect, it } from 'vitest';
import { nextQuestion } from '../src/services/conversation-state-machine.js';
import {
  chooseReply,
  EMERGENCY_MESSAGE,
  EMERGENCY_TRANSFER_MESSAGE,
  HUMAN_REQUEST_MESSAGE,
  HUMAN_TRANSFER_MESSAGE,
  type ReplyInput
} from '../src/services/reply.js';

const AI_QUESTION = 'Could you repeat that?';
const base: ReplyInput = {
  hazard: false,
  emergencyAnnounced: false,
  canTransfer: false,
  stateBefore: 'identify_service',
  updated: { state: 'identify_location', facts: { serviceCategory: 'plumbing', problemDescription: 'leak' } },
  promptVersion: 'voice-turn-v6',
  aiQuestion: AI_QUESTION
};

describe('chooseReply', () => {
  it('asks the state machine question on a normal turn', () => {
    expect(chooseReply(base)).toBe(nextQuestion('identify_location', base.updated!.facts));
  });

  it('announces the first hazard in any state, even after the call escalated or completed', () => {
    for (const state of ['identify_service', 'escalated', 'completed'] as const) {
      const input = { ...base, hazard: true, stateBefore: state, updated: { state, facts: {} } };
      expect(chooseReply(input)).toBe(EMERGENCY_MESSAGE);
      expect(chooseReply({ ...input, canTransfer: true })).toBe(EMERGENCY_TRANSFER_MESSAGE);
    }
  });

  it('announces the hazard even when the database is down', () => {
    expect(chooseReply({ ...base, hazard: true, stateBefore: undefined, updated: undefined })).toBe(EMERGENCY_MESSAGE);
  });

  it('does not repeat the emergency line for a second hazard', () => {
    const reply = chooseReply({ ...base, hazard: true, emergencyAnnounced: true, stateBefore: 'escalated', updated: { state: 'escalated', facts: {} } });
    expect(reply).not.toBe(EMERGENCY_MESSAGE);
  });

  it('answers a request for a person once, by transfer or by taking details', () => {
    const input = { ...base, updated: { state: 'escalated' as const, facts: { humanAssistanceRequested: true } } };
    expect(chooseReply(input)).toBe(HUMAN_REQUEST_MESSAGE);
    expect(chooseReply({ ...input, canTransfer: true })).toBe(HUMAN_TRANSFER_MESSAGE);
    expect(chooseReply({ ...input, stateBefore: 'escalated' })).not.toBe(HUMAN_REQUEST_MESSAGE);
  });

  it("uses the AI's question when it couldn't understand, or with no saved state", () => {
    expect(chooseReply({ ...base, promptVersion: 'voice-turn-v6-fallback' })).toBe(AI_QUESTION);
    expect(chooseReply({ ...base, promptVersion: 'voice-turn-v6-error' })).toBe(AI_QUESTION);
    expect(chooseReply({ ...base, updated: undefined })).toBe(AI_QUESTION);
  });

  it('stays silent after the call already completed', () => {
    expect(chooseReply({ ...base, stateBefore: 'completed', updated: { state: 'completed', facts: {} } })).toBeUndefined();
    // The turn that completes the call still gets the closing line.
    expect(chooseReply({ ...base, stateBefore: 'confirm_action', updated: { state: 'completed', facts: {} } }))
      .toBe(nextQuestion('completed', {}));
  });
});
