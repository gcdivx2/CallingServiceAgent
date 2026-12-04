export type VoiceEvent = {
  eventId: string;
  callSid: string;
  streamSid: string;
  from: string;
  to: string;
  transcript: string;
  hazard: string | null;
  extraction: Record<string, unknown>;
  occurredAt: string;
};
