import type { Request, Response } from 'express';
import twilio from 'twilio';
import type { Pool } from 'pg';
import { upsertCapturedCall } from '../services/conversation-capture.js';

export async function inboundVoice(req: Request, res: Response, database?: Pool) {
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
    url: `${process.env.PUBLIC_BASE_URL!.replace(/^http/, 'ws')}/media-stream`
  });

  stream.parameter({ name: 'callSid', value: callSid });
  res.type('text/xml').send(response.toString());
}
