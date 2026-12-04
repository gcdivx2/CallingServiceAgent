import express from 'express';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { inboundVoice } from './routes/twilio.js';
import { createDeepgram } from './services/deepgram.js';
import { createOpenAI } from './services/openai.js';
import { postToMake } from './services/make.js';
import { TranscriptBuffer } from './services/transcript-buffer.js';
import { detectHazard } from './services/hazard-check.js';
import { createDatabasePool } from './services/database.js';
import {
  upsertCapturedCall,
  insertCapturedTurn,
  insertCallDecision,
  completeCapturedCall
} from './services/conversation-capture.js';
import type { VoiceEvent } from './types/events.js';
import { ConversationStateManager, getRemainingFields, type ConversationFacts } from './services/conversation-state-machine.js';
import type { TurnContext } from './services/openai.js';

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
  const conversationStateManager = database ? new ConversationStateManager(database) : undefined;

  // Turns run one at a time per call, so a slow OpenAI reply can't let an older turn overwrite a newer one.
  let turnQueue = Promise.resolve();

  async function handleTurn(finalText: string, confidence?: number) {
    try {
      turnSequence += 1;
      if (database && callSid) {
        await insertCapturedTurn(database, callSid, finalText, turnSequence, confidence);
      }

      const hazard = detectHazard(finalText);
      if (hazard) console.warn(`Hazard keyword (${hazard}) on call ${callSid}; escalating`);

      // Tell the model where the call is, so its question follows the call instead of starting over.
      let context: TurnContext | undefined;
      if (conversationStateManager && callSid) {
        try {
          const current = await conversationStateManager.load(callSid);
          if (current) {
            context = { state: current.state, knownFacts: current.facts, stillNeeded: getRemainingFields(current.state, current.facts) };
          }
        } catch (error) {
          console.error('Failed to load conversation state for the turn prompt', error);
        }
      }

      const extraction = await extract(finalText, context);

      if (database && callSid) {
        await insertCallDecision(database, {
          callSid,
          turnSequence,
          intent: extraction.payload.intent,
          urgency: extraction.payload.urgency,
          nextQuestion: extraction.payload.nextQuestion,
          extractedFacts: extraction.payload.extractedFacts as unknown as Record<string, unknown>,
          missingFields: extraction.payload.missingFields,
          suggestedAction: extraction.payload.suggestedAction,
          requiresHuman: extraction.payload.requiresHuman,
          confidence: extraction.payload.confidence,
          payload: extraction.payload as unknown as Record<string, unknown>,
          model: extraction.model,
          promptVersion: extraction.promptVersion,
          latencyMs: extraction.latencyMs,
          inputTokens: extraction.inputTokens,
          outputTokens: extraction.outputTokens
        });
      }

      if (conversationStateManager && callSid) {
        try {
          const extractedFacts: ConversationFacts = {};
          const facts = extraction.payload.extractedFacts;
          if (facts.callerName !== null) extractedFacts.callerName = facts.callerName;
          if (facts.callerPhone !== null) extractedFacts.callerPhone = facts.callerPhone;
          if (facts.address !== null) extractedFacts.address = facts.address;
          if (facts.accessNotes !== null) extractedFacts.accessNotes = facts.accessNotes;
          if (facts.serviceCategory !== null) extractedFacts.serviceCategory = facts.serviceCategory;
          if (facts.problemDescription !== null) extractedFacts.problemDescription = facts.problemDescription;
          if (facts.callbackPreference !== null) extractedFacts.callbackPreference = facts.callbackPreference;
          if (facts.appointmentPreference !== null) extractedFacts.appointmentPreference = facts.appointmentPreference;
          if (facts.humanAssistanceRequested) extractedFacts.humanAssistanceRequested = true;
          extractedFacts.urgency = extraction.payload.urgency;
          if (hazard) {
            extractedFacts.hazard = hazard;
            extractedFacts.urgency = 'critical';
          }

          await conversationStateManager.processTurn(callSid, {
            suggestedState: hazard ? 'escalated' : extraction.payload.suggestedState,
            extractedFacts,
            nextQuestion: extraction.payload.nextQuestion,
            awaitingField: extraction.payload.missingFields[0]
          }, extraction.promptVersion, extraction.model, turnSequence);
        } catch (error) {
          console.error('Conversation state update failed', error);
        }
      }

      const event: VoiceEvent = {
        eventId: randomUUID(),
        callSid,
        streamSid,
        from,
        to,
        transcript: finalText,
        hazard: hazard ?? null,
        extraction: extraction.payload,
        occurredAt: new Date().toISOString()
      };
      if (config.makeWebhookUrl && config.makeWebhookSecret) {
        await postToMake(config.makeWebhookUrl, config.makeWebhookSecret, event);
      }
    } catch (error) {
      console.error('Post-transcription pipeline error', error);
    }
  }

  // The Deepgram SDK queues audio sent before its socket opens but never sends that queue,
  // which cut off the caller's first words. Hold early audio here and send it on open.
  // Capped at 10 s (500 frames of 20 ms) in case Deepgram never connects.
  let deepgramOpen = false;
  const earlyAudio: ArrayBuffer[] = [];
  dg.on('open', () => {
    console.log('Deepgram connection open');
    deepgramOpen = true;
    for (const chunk of earlyAudio.splice(0)) dg.send(chunk);
  });
  dg.on('Results', (message: unknown) => {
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
      const finalText = buffer.take();
      if (!finalText) return;
      const confidence = alternative?.confidence;
      turnQueue = turnQueue.then(() => handleTurn(finalText, confidence));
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
        }).then(async () => {
          await conversationStateManager?.initialize(callSid, 'voice-agent-v1', config.openaiModel);
        }).catch(error => console.error('Failed to initialize captured call state', error));
      }
    } else if (message.event === 'media' && message.media?.payload) {
      const audio = Buffer.from(message.media.payload, 'base64');
      const chunk = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer;
      if (deepgramOpen) dg.send(chunk);
      else if (earlyAudio.length < 500) earlyAudio.push(chunk);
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
