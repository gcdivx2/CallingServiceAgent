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
import { createTts } from './services/tts.js';
import { isValidStreamToken } from './services/twilio-auth.js';
import { createDatabasePool } from './services/database.js';
import {
  upsertCapturedCall,
  insertCapturedTurn,
  insertCallDecision,
  completeCapturedCall
} from './services/conversation-capture.js';
import type { VoiceEvent } from './types/events.js';
import { ConversationStateManager, getRemainingFields, nextQuestion, FIXED_QUESTIONS, type ConversationFacts, type PersistedConversationState } from './services/conversation-state-machine.js';
import type { TurnContext } from './services/openai.js';

if (!config.twilioAuthToken) {
  console.warn('TWILIO_AUTH_TOKEN is not set: Twilio requests are NOT verified. Use this only for local development.');
}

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
const tts = createTts(config.deepgramApiKey);

// shortcut: fixed wording for every company, move to company settings in Slice 2.
const GREETING = "Hi, thanks for calling. I'm an automated assistant. How can I help you today?";
// Only says what the system actually does today: owner alerts are not built yet (Slice 1 step 7).
const EMERGENCY_MESSAGE = 'This sounds like it could be an emergency. If anyone is in danger, or you smell gas, '
  + 'please leave the building now and call 911. I have marked this call as urgent.';
const HUMAN_REQUEST_MESSAGE = "I've noted that you'd like to speak with a person. Can I get your name and the best number to reach you?";
// Synthesize the fixed lines at startup so callers don't wait for them.
for (const line of [GREETING, EMERGENCY_MESSAGE, HUMAN_REQUEST_MESSAGE, ...FIXED_QUESTIONS]) {
  tts(line).catch(error => console.error('Failed to pre-synthesize agent line', error));
}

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

  // A real Twilio stream sends its start message right away; drop sockets that don't.
  const startDeadline = setTimeout(() => {
    if (callSid) return;
    console.warn('Closed a media stream that sent no valid start message');
    dg.finish();
    twilioSocket.close(1008, 'No start message');
  }, 5000);

  // Agent speech goes back to Twilio in order. Each utterance ends with a mark that Twilio
  // echoes back once the caller has heard it.
  let speechQueue = Promise.resolve();
  let utteranceCount = 0;
  // Marks sent but not yet echoed by Twilio: while any remain, the caller is still hearing the agent.
  const unheardMarks = new Set<string>();

  // Barge-in: when the caller starts talking over the agent, tell Twilio to drop the queued speech.
  function stopSpeaking() {
    if (unheardMarks.size === 0 || !streamSid || twilioSocket.readyState !== twilioSocket.OPEN) return;
    twilioSocket.send(JSON.stringify({ event: 'clear', streamSid }));
    unheardMarks.clear();
    console.log('Caller talked over the agent; stopped playback');
  }
  function speak(text: string) {
    if (!text.trim()) return;
    speechQueue = speechQueue.then(async () => {
      if (!streamSid || twilioSocket.readyState !== twilioSocket.OPEN) return;
      try {
        const startedAt = Date.now();
        const audio = await tts(text);
        for (let offset = 0; offset < audio.length; offset += 160) {
          twilioSocket.send(JSON.stringify({
            event: 'media',
            streamSid,
            media: { payload: audio.subarray(offset, offset + 160).toString('base64') }
          }));
        }
        utteranceCount += 1;
        const markName = `utterance-${utteranceCount}`;
        unheardMarks.add(markName);
        twilioSocket.send(JSON.stringify({ event: 'mark', streamSid, mark: { name: markName } }));
        console.log(`Agent says (TTS ${Date.now() - startedAt} ms): ${text}`);
      } catch (error) {
        console.error('Agent speech failed', error);
      }
    });
  }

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
      let updated: PersistedConversationState | undefined;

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
          if (facts.confirmed !== null) extractedFacts.confirmed = facts.confirmed;
          extractedFacts.urgency = extraction.payload.urgency;
          if (hazard) {
            extractedFacts.hazard = hazard;
            extractedFacts.urgency = 'critical';
          }

          updated = await conversationStateManager.processTurn(callSid, {
            suggestedState: hazard ? 'escalated' : extraction.payload.suggestedState,
            extractedFacts,
            nextQuestion: extraction.payload.nextQuestion,
            awaitingField: extraction.payload.missingFields[0]
          }, extraction.promptVersion, extraction.model, turnSequence);
        } catch (error) {
          console.error('Conversation state update failed', error);
        }
      }

      // The state machine picks the next question; the model's own question is only used to ask the
      // caller to repeat when it couldn't understand them, or when there is no database.
      const justEscalated = updated?.state === 'escalated' && context?.state !== 'escalated';
      const misunderstood = /-(fallback|error)$/.test(extraction.promptVersion);
      if (hazard && (justEscalated || !updated)) speak(EMERGENCY_MESSAGE);
      else if (justEscalated) speak(HUMAN_REQUEST_MESSAGE);
      else if (!updated || misunderstood) speak(extraction.payload.nextQuestion);
      else if (!(updated.state === 'completed' && context?.state === 'completed')) speak(nextQuestion(updated.state, updated.facts));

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
    // Interim results arrive within a few hundred ms of the caller speaking, so react to those, not finals.
    stopSpeaking();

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
      mark?: { name?: string };
    };
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (message.event === 'start') {
      const startCallSid = message.start?.callSid ?? message.start?.customParameters?.callSid ?? '';
      if (config.twilioAuthToken && !isValidStreamToken(
        config.twilioAuthToken, startCallSid, message.start?.customParameters?.token
      )) {
        console.warn('Rejected a media stream with a missing or invalid stream token');
        dg.finish();
        twilioSocket.close(1008, 'Unauthorized');
        return;
      }
      clearTimeout(startDeadline);
      streamSid = message.streamSid ?? '';
      callSid = startCallSid;
      speak(GREETING);
      if (database && callSid) {
        void upsertCapturedCall(database, {
          callSid,
          streamSid,
          status: 'in_progress'
        }).then(async () => {
          await conversationStateManager?.initialize(callSid, 'voice-agent-v1', config.openaiModel);
        }).catch(error => console.error('Failed to initialize captured call state', error));
      }
    } else if (message.event === 'media' && callSid && message.media?.payload) {
      const audio = Buffer.from(message.media.payload, 'base64');
      const chunk = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer;
      if (deepgramOpen) dg.send(chunk);
      else if (earlyAudio.length < 500) earlyAudio.push(chunk);
    } else if (message.event === 'mark') {
      if (message.mark?.name) unheardMarks.delete(message.mark.name);
      console.log(`Caller heard ${message.mark?.name ?? 'an utterance'}`);
    } else if (message.event === 'stop') {
      dg.finish();
      if (database && callSid) {
        void completeCapturedCall(database, callSid)
          .catch(error => console.error('Failed to complete captured call', error));
      }
    }
  });

  twilioSocket.on('close', () => {
    clearTimeout(startDeadline);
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
