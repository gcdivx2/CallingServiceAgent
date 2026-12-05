import type { ConversationFacts } from './conversation-state-machine.js';

export type CallSummaryInput = {
  from?: string | null;
  state?: string | null;
  facts?: ConversationFacts;
  missingFields?: string[];
  transferredTo?: string;
};

const FIELD_NAMES: Record<string, string> = {
  serviceCategory: 'type of service',
  problemDescription: 'problem',
  address: 'address',
  callerName: 'name',
  callerPhone: 'phone number',
  callbackOrAppointmentPreference: 'callback or appointment preference',
  confirmed: 'confirmation of the next step'
};

// Built only from facts the state machine kept, not written by the AI, so it can't add anything the caller didn't say.
export function buildCallSummary({ from, state, facts = {}, missingFields = [], transferredTo }: CallSummaryInput) {
  const emergency = Boolean(facts.hazard) || facts.urgency === 'critical';
  const service = facts.serviceCategory ?? 'service';
  const who = facts.callerName ?? from ?? 'unknown caller';
  const subject = `${emergency ? 'EMERGENCY: ' : ''}New ${service} call from ${who}`;

  const lines = [
    emergency ? 'EMERGENCY: the caller described a possible hazard and was told to leave and call 911 if anyone is in danger.' : '',
    `Caller: ${facts.callerName ?? 'name not given'}`,
    `Phone they gave: ${facts.callerPhone ?? 'not given'}`,
    `Caller ID: ${from || 'unknown'}`,
    `Address: ${facts.address ?? 'not given'}`,
    `Service: ${facts.serviceCategory ?? 'not identified'}`,
    `Problem: ${facts.problemDescription ?? 'not described'}`,
    `Urgency: ${facts.urgency ?? 'unknown'}`,
    facts.hazard ? `Hazard: ${String(facts.hazard).replace(/_/g, ' ')}` : '',
    facts.callbackPreference ? `Wants a call back: ${facts.callbackPreference}` : '',
    facts.appointmentPreference ? `Wants an appointment: ${facts.appointmentPreference}` : '',
    facts.accessNotes ? `Access notes: ${facts.accessNotes}` : '',
    facts.humanAssistanceRequested ? 'Asked to speak with a person.' : '',
    transferredTo ? `The call was transferred to ${transferredTo}.`
      : state === 'completed' ? 'The caller confirmed the next step.'
      : state === 'escalated' ? 'The call was escalated: follow up with this caller personally.'
      : `Call ended before it was finished (last step: ${(state ?? 'not started').replace(/_/g, ' ')}).`,
    missingFields.length ? `Still needed: ${missingFields.map(field => FIELD_NAMES[field] ?? field).join(', ')}` : ''
  ];
  return { subject, text: lines.filter(Boolean).join('\n') };
}
