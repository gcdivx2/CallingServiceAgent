import twilio from 'twilio';

const RING_SECONDS = 20;
// Plays when the person doesn't answer, and also after they hang up first, so it must fit both.
const AFTER_DIAL = "If you still need help, we have your details and someone will call you back. Goodbye.";

// Replacing the call's TwiML ends the media stream and dials the person instead.
export function transferTwiml(toPhone: string): string {
  const response = new twilio.twiml.VoiceResponse();
  response.dial({ timeout: RING_SECONDS }, toPhone);
  response.say(AFTER_DIAL);
  return response.toString();
}

export type TransferCall = (callSid: string) => Promise<void>;

export function createCallTransfer(accountSid: string, authToken: string, toPhone: string): TransferCall {
  const client = twilio(accountSid, authToken);
  return async callSid => {
    await client.calls(callSid).update({ twiml: transferTwiml(toPhone) });
  };
}
