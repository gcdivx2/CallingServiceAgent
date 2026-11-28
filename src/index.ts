import express from 'express';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { inboundVoice } from './routes/twilio.js';
import { createDeepgram } from './services/deepgram.js';
import { createOpenAI } from './services/openai.js';
import { postToMake } from './services/make.js';
import { TranscriptBuffer } from './services/transcript-buffer.js';
import { createDatabasePool } from './services/database.js';
import {
  upsertCapturedCall,
  insertCapturedTurn,
  insertCapturedExtraction,
  completeCapturedCall
} from './services/conversation-capture.js';
import type { VoiceEvent } from './types/events.js';

const app = express();
const database = createDatabasePool(config.databaseUrl);
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.get('/health', async (_req, res) => {
  if (!database) {
    res.json({ ok: true, database: 'not_configured' });
    return;
  }

  try {
    await database.query('SELECT 1');
    res.json({ ok: true, database: 'connected' });
  } catch (error) {
    console.error('Database health check failed', error);
    res.status(503).json({ ok: false, database: 'disconnected' });
  }
});
app.post('/voice/inbound', (req, res) => {
  void inboundVoice(req, res, database);
});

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
  let turnSequence = 0;
  const from = '';
  const to = '';
  const buffer = new TranscriptBuffer();
  const dg = createDeepgram(config.deepgramApiKey);

  dg.on('open', () => console.log('Deepgram connection open'));
  dg.on('Results', async (message: unknown) => {
    const payload = message as {
      channel?: { alternatives?: Array<{ transcript?: string; confidence?: number }> };
      is_final?: boolean;
      speech_final?: boolean;
    };
    const alternative = payload.channel?.alternatives?.[0];
    const transcript = alternative?.transcript?.trim();
    if (!transcript) return;

    if (payload.is_final || payload.speech_final) {
      buffer.append(transcript);
      try {
        const finalText = buffer.take();
        if (!finalText) return;

        turnSequence += 1;
        if (database && callSid) {
          await insertCapturedTurn(database, callSid, finalText, turnSequence, alternative?.confidence);
        }

        const extraction = await extract(finalText);
        if (database && callSid) {
          await insertCapturedExtraction(database, {
            callSid,
            eventId: randomUUID(),
            transcript: finalText,
            payload: extraction.payload,
            model: extraction.model,
            promptVersion: extraction.promptVersion,
            latencyMs: extraction.latencyMs,
            inputTokens: extraction.inputTokens,
            outputTokens: extraction.outputTokens
          });
        }

        const event: VoiceEvent = {
          eventId: randomUUID(),
          callSid,
          streamSid,
          from,
          to,
          transcript: finalText,
          extraction: extraction.payload,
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
      if (database && callSid) {
        void upsertCapturedCall(database, {
          callSid,
          streamSid,
          status: 'in_progress'
        }).catch(error => console.error('Failed to update captured call', error));
      }
    } else if (message.event === 'media' && message.media?.payload) {
      const audio = Buffer.from(message.media.payload, 'base64');
      dg.send(audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer);
    } else if (message.event === 'stop') {
      dg.finish();
      if (database && callSid) {
        void completeCapturedCall(database, callSid)
          .catch(error => console.error('Failed to complete captured call', error));
      }
    }
  });

  twilioSocket.on('close', () => {
    dg.finish();
    if (database && callSid) {
      void completeCapturedCall(database, callSid)
        .catch(error => console.error('Failed to complete captured call', error));
    }
  });
});

async function shutdown() {
  wss.close();
  server.close(async () => {
    await database?.end();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
