import { createHmac, timingSafeEqual } from 'node:crypto';
import twilio from 'twilio';

// Twilio signs every webhook with the account auth token (X-Twilio-Signature over the full URL and form fields).
export function isValidTwilioWebhook(
  authToken: string,
  signature: string | undefined,
  url: string,
  params: Record<string, string>
): boolean {
  return !!signature && twilio.validateRequest(authToken, signature, url, params);
}

// The media stream WebSocket is authorized with a per-call token: the signed inbound webhook hands it
// to Twilio as a stream parameter, and the stream's start message must carry it back.
export function streamToken(authToken: string, callSid: string): string {
  return createHmac('sha256', authToken).update(`media-stream:${callSid}`).digest('hex');
}

export function isValidStreamToken(authToken: string, callSid: string, token: string | undefined): boolean {
  if (!callSid || !token) return false;
  const expected = Buffer.from(streamToken(authToken, callSid));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
