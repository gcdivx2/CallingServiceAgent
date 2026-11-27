import express from 'express';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { inboundVoice } from './routes/twilio.js';
import { createDeepgram } from './services/deepgram.js';
import { createOpenAI } from './services/openai.js';
import { postToMake } from './services/make.js';
import { TranscriptBuffer } from './services/transcript-buffer.js';
import type { VoiceEvent } from './types/events.js';

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.get('/health', (_req, res) => res.json({ ok: true }));
app.post('/voice/inbound', inboundVoice);

const server = app.listen(config.port, () => {
  console.log(`Listening on port ${config.port}`);
});

const wss = new WebSocketServer({ noServer: true });
const extract = createOpenAI(config.openaiApiKey, config.openaiModel);

server.on('upgrade', (request, socket, head) => {
  if (request.url !== '/media-stream') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws));
});

wss.on('connection', (twilioSocket: WebSocket) => {
  let callSid = '';
  let streamSid = '';
  const from = '';
  const to = '';
  const buffer = new TranscriptBuffer();
  const dg = createDeepgram(config.deepgramApiKey);

  dg.on('open', () => console.log('Deepgram connection open'));
  dg.on('Results', async (message: unknown) => {
    const payload = message as {
      channel?: { alternatives?: Array<{ transcript?: string }> };
      is_final?: boolean;
      speech_final?: boolean;
    };
    const transcript = payload.channel?.alternatives?.[0]?.transcript?.trim();
    if (!transcript) return;

    if (payload.is_final || payload.speech_final) {
      buffer.append(transcript);
      try {
        const finalText = buffer.take();
        if (!finalText) return;
        const extraction = await extract(finalText);
        const event: VoiceEvent = {
          eventId: randomUUID(),
          callSid,
          streamSid,
          from,
          to,
          transcript: finalText,
          extraction,
          occurredAt: new Date().toISOString()
        };
        await postToMake(config.makeWebhookUrl, config.makeWebhookSecret, event);
      } catch (error) {
        console.error('Post-transcription pipeline error', error);
      }
    }
  });
  dg.on('error', (error: unknown) => console.error('Deepgram error', error));

  twilioSocket.on('message', (raw: RawData) => {
    let message: {
      event: string;
      streamSid?: string;
      start?: { callSid?: string; customParameters?: Record<string, string> };
      media?: { payload?: string };
    };
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (message.event === 'start') {
      streamSid = message.streamSid ?? '';
      callSid = message.start?.callSid ?? message.start?.customParameters?.callSid ?? '';
    } else if (message.event === 'media' && message.media?.payload) {
      const audio = Buffer.from(message.media.payload, 'base64');
      dg.send(audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer);
    } else if (message.event === 'stop') {
      dg.finish();
    }
  });

  twilioSocket.on('close', () => dg.finish());
  twilioSocket.on('error', error => console.error('Twilio stream error', error));
});

async function shutdown() {
  wss.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
