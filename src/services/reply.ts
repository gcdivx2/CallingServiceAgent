import { nextQuestion, type ConversationFacts, type ConversationState } from './conversation-state-machine.js';

// Only says what the system actually does: with transfer set up it connects the caller, otherwise it marks the call.
const EMERGENCY_ADVICE = 'This sounds like it could be an emergency. If anyone is in danger, or you smell gas, '
  + 'please leave the building now and call 911.';
export const EMERGENCY_MESSAGE = `${EMERGENCY_ADVICE} I have marked this call as urgent.`;
export const EMERGENCY_TRANSFER_MESSAGE = `${EMERGENCY_ADVICE} I'm connecting you to someone now.`;
export const HUMAN_TRANSFER_MESSAGE = "Of course. I'm connecting you to someone now.";
export const HUMAN_REQUEST_MESSAGE = "I've noted that you'd like to speak with a person. Can I get your name and the best number to reach you?";

export type ReplyInput = {
  hazard: boolean;
  emergencyAnnounced: boolean; // the emergency line already played on this call
  canTransfer: boolean;
  stateBefore?: string; // undefined when the state couldn't be loaded
  updated?: { state: ConversationState; facts: ConversationFacts }; // undefined with no database or a failed save
  promptVersion: string;
  aiQuestion: string;
};

// What the agent says after a caller's turn, or undefined to stay silent.
// The state machine picks the question; the AI's own question is only used when it couldn't understand
// the caller, or when there is no saved state to pick from.
export function chooseReply(input: ReplyInput): string | undefined {
  const { updated, stateBefore } = input;
  if (input.hazard && !input.emergencyAnnounced) return input.canTransfer ? EMERGENCY_TRANSFER_MESSAGE : EMERGENCY_MESSAGE;
  if (updated?.state === 'escalated' && stateBefore !== 'escalated') {
    return input.canTransfer ? HUMAN_TRANSFER_MESSAGE : HUMAN_REQUEST_MESSAGE;
  }
  if (!updated || /-(fallback|error)$/.test(input.promptVersion)) return input.aiQuestion;
  // The call already finished on an earlier turn: nothing more to ask.
  if (updated.state === 'completed' && stateBefore === 'completed') return undefined;
  return nextQuestion(updated.state, updated.facts);
}
