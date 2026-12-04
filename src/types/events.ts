export type VoiceEvent = {
  eventId: string;
  callSid: string;
  streamSid: string;
  from: string;
  to: string;
  transcript: string;
  extraction: Record<string, unknown>;
  occurredAt: string;
};
