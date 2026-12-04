import type { Request, Response } from 'express';
import twilio from 'twilio';
import type { Pool } from 'pg';
import { config } from '../config.js';
import { upsertCapturedCall } from '../services/conversation-capture.js';
import { isValidTwilioWebhook, streamToken } from '../services/twilio-auth.js';

export async function inboundVoice(req: Request, res: Response, database?: Pool) {
  // Twilio signs the exact public URL it called, including any query string.
  if (config.twilioAuthToken && !isValidTwilioWebhook(
    config.twilioAuthToken,
    req.header('X-Twilio-Signature'),
    `${config.publicBaseUrl}${req.originalUrl}`,
    req.body ?? {}
  )) {
    console.warn('Rejected /voice/inbound request with a missing or invalid Twilio signature');
    res.status(403).send('Invalid Twilio signature');
    return;
  }

  const callSid = String(req.body.CallSid ?? '');

  if (database && callSid) {
    try {
      await upsertCapturedCall(database, {
        callSid,
        from: String(req.body.From ?? ''),
        to: String(req.body.To ?? ''),
        status: 'ringing'
      });
    } catch (error) {
      console.error('Failed to persist inbound call', error);
    }
  }

  const response = new twilio.twiml.VoiceResponse();
  const connect = response.connect();
  const stream = connect.stream({
    url: `${config.publicBaseUrl.replace(/^http/, 'ws')}/media-stream`
  });

  stream.parameter({ name: 'callSid', value: callSid });
  // The stream's start message doesn't carry the caller's numbers, so pass them along like the call SID.
  stream.parameter({ name: 'from', value: String(req.body.From ?? '') });
  stream.parameter({ name: 'to', value: String(req.body.To ?? '') });
  if (config.twilioAuthToken) {
    stream.parameter({ name: 'token', value: streamToken(config.twilioAuthToken, callSid) });
  }
  res.type('text/xml').send(response.toString());
}
