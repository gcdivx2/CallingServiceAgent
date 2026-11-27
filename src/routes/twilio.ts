import type { Request, Response } from 'express';
import { twiml } from 'twilio';

export function inboundVoice(req: Request, res: Response) {
  const response = new twiml.VoiceResponse();
  const connect = response.connect();
  const stream = connect.stream({
    url: `${process.env.PUBLIC_BASE_URL!.replace(/^http/, 'ws')}/media-stream`
  });

  stream.parameter({ name: 'callSid', value: String(req.body.CallSid ?? '') });
  res.type('text/xml').send(response.toString());
}
