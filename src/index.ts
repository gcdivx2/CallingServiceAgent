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
import { createCallMetrics, saveCallMetrics, summarizeCallMetrics } from './services/call-metrics.js';
import { createDatabasePool } from './services/database.js';
import {
  upsertCapturedCall,
  insertCapturedTurn,
  insertCallDecision
} from './services/conversation-capture.js';
import { buildCallSummary } from './services/call-summary.js';
import { createEmailSender, finishCall, startOutboxWorker } from './services/outbox.js';
import { createCallTransfer } from './services/transfer.js';
import type { VoiceEvent } from './types/events.js';
import { ConversationStateManager, getRemainingFields, nextQuestion, isUsNumber, FIXED_QUESTIONS, type ConversationFacts, type PersistedConversationState } from './services/conversation-state-machine.js';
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
const stopOutboxWorker = database
  ? startOutboxWorker(database, createEmailSender(config.resendApiKey, config.emailFrom), `server-${process.pid}`)
  : undefined;
if (!config.ownerEmail) console.warn('OWNER_EMAIL is not set: call summaries are saved but not emailed.');
const extract = createOpenAI(config.openaiApiKey, config.openaiModel);
const tts = createTts(config.deepgramApiKey);

// shortcut: fixed wording for every company, move to company settings in Slice 2.
const GREETING = "Hi, thanks for calling. I'm an automated assistant. How can I help you today?";
// Only says what the system actually does: with transfer set up it connects the caller, otherwise it marks the call.
const EMERGENCY_ADVICE = 'This sounds like it could be an emergency. If anyone is in danger, or you smell gas, '
  + 'please leave the building now and call 911.';
const EMERGENCY_MESSAGE = `${EMERGENCY_ADVICE} I have marked this call as urgent.`;
const EMERGENCY_TRANSFER_MESSAGE = `${EMERGENCY_ADVICE} I'm connecting you to someone now.`;
const HUMAN_TRANSFER_MESSAGE = "Of course. I'm connecting you to someone now.";
const TRANSFER_FAILED_MESSAGE = "I couldn't reach anyone just now. Can I get your name and the best number to reach you?";
// Pre-synthesized, so it still plays when synthesizing a new line fails. Asking again re-runs the turn.
const SPEECH_FAILED_MESSAGE = "Sorry, I'm having a little trouble on my end. Could you say that once more?";
const HUMAN_REQUEST_MESSAGE = "I've noted that you'd like to speak with a person. Can I get your name and the best number to reach you?";
// Speech-to-text dropped mid-call: the agent can no longer hear, so it hands over or hangs up instead of asking questions.
const CANT_HEAR_TRANSFER_MESSAGE = "Sorry, I'm having trouble hearing you. Let me connect you to someone.";
const CANT_HEAR_GOODBYE_MESSAGE = "Sorry, I'm having trouble hearing you right now. Someone will call you back shortly. Goodbye.";
// Synthesize the fixed lines at startup so callers don't wait for them.
const transferCall = config.twilioAccountSid && config.transferPhone
  ? createCallTransfer(config.twilioAccountSid, config.twilioAuthToken, config.transferPhone)
  : undefined;
if (!transferCall) console.warn('Call transfer is off (needs TWILIO_ACCOUNT_SID and TRANSFER_PHONE): escalated calls only take details.');
const TRANSFER_LINES = transferCall
  ? [EMERGENCY_TRANSFER_MESSAGE, HUMAN_TRANSFER_MESSAGE, TRANSFER_FAILED_MESSAGE, CANT_HEAR_TRANSFER_MESSAGE]
  : [];
for (const line of [
  GREETING, EMERGENCY_MESSAGE, HUMAN_REQUEST_MESSAGE, SPEECH_FAILED_MESSAGE, CANT_HEAR_GOODBYE_MESSAGE,
  ...TRANSFER_LINES, ...FIXED_QUESTIONS
]) {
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
  let from = '';
  let to = '';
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
  let speechQueue: Promise<unknown> = Promise.resolve();
  const metrics = createCallMetrics();
  let audioStartedAt = 0; // when the first caller audio frame arrived; Deepgram timestamps count from here
  let utteranceCount = 0;
  // Marks sent but not yet echoed by Twilio: while any remain, the caller is still hearing the agent.
  const unheardMarks = new Set<string>();
  const heardWaiters: (() => void)[] = [];
  const wakeIfAllHeard = () => {
    if (unheardMarks.size === 0) heardWaiters.splice(0).forEach(resolve => resolve());
  };
  // Resolves once the caller has heard everything sent (or barged in), or after maxMs if Twilio never echoes.
  const waitUntilHeard = (maxMs = 20_000) => unheardMarks.size === 0
    ? Promise.resolve()
    : new Promise<void>(resolve => {
      heardWaiters.push(resolve);
      setTimeout(resolve, maxMs);
    });

  // Hands the call to a person once they've heard why; if Twilio refuses, the agent goes back to taking details.
  let transferredTo: string | undefined;
  let transfer: Promise<void> = Promise.resolve();
  function transferToPerson(fallback: string | null = TRANSFER_FAILED_MESSAGE) {
    return transfer = transfer.then(async () => {
      if (!transferCall || transferredTo) return;
      await waitUntilHeard();
      try {
        await transferCall(callSid);
        transferredTo = config.transferPhone;
        console.log(`Call ${callSid} transferred to the owner's phone`);
      } catch (error) {
        console.error('Call transfer failed', error);
        if (fallback) await speak(fallback);
      }
    });
  }

  // Barge-in: when the caller starts talking over the agent, tell Twilio to drop the queued speech.
  function stopSpeaking() {
    if (unheardMarks.size === 0 || !streamSid || twilioSocket.readyState !== twilioSocket.OPEN) return;
    twilioSocket.send(JSON.stringify({ event: 'clear', streamSid }));
    unheardMarks.clear();
    wakeIfAllHeard();
    metrics.interruptions += 1;
    console.log('Caller talked over the agent; stopped playback');
  }
  const sendAudio = (frame: Buffer) => twilioSocket.send(JSON.stringify({
    event: 'media',
    streamSid,
    media: { payload: frame.toString('base64') }
  }));

  // Resolves with the time the first audio was handed to Twilio, or undefined if nothing was sent.
  // Audio is sent as Deepgram streams it; a mark after the last frame tells us when the caller has heard it all.
  function speak(text: string, isFallback = false): Promise<number | undefined> {
    if (!text.trim()) return Promise.resolve(undefined);
    const spoken = speechQueue.then(async () => {
      if (!streamSid || twilioSocket.readyState !== twilioSocket.OPEN) return undefined;
      const startedAt = Date.now();
      utteranceCount += 1;
      const markName = `utterance-${utteranceCount}`;
      let firstAudioAt: number | undefined;
      let pending = Buffer.alloc(0);
      // Barge-in (stopSpeaking clears the mark) or a hang-up stops the rest of the stream from being sent.
      const stillSpeaking = () => unheardMarks.has(markName) && twilioSocket.readyState === twilioSocket.OPEN;
      try {
        if (!tts.isCached(text)) metrics.ttsCharacters += text.length;
        const audio = await tts(text, chunk => {
          if (firstAudioAt === undefined) {
            firstAudioAt = Date.now();
            unheardMarks.add(markName);
            metrics.textToSpeechMs.push(firstAudioAt - startedAt);
          }
          if (!stillSpeaking()) return;
          pending = Buffer.concat([pending, chunk]);
          const whole = pending.length - (pending.length % 160); // Twilio plays 20 ms frames of 160 bytes
          for (let offset = 0; offset < whole; offset += 160) sendAudio(pending.subarray(offset, offset + 160));
          pending = pending.subarray(whole);
        });
        if (firstAudioAt === undefined || !stillSpeaking()) return firstAudioAt;
        if (pending.length) sendAudio(pending);
        metrics.agentSpeakingSeconds += audio.length / 8000;
        twilioSocket.send(JSON.stringify({ event: 'mark', streamSid, mark: { name: markName } }));
        console.log(`Agent says (first audio ${firstAudioAt - startedAt} ms, all ${Date.now() - startedAt} ms): ${text}`);
        return firstAudioAt;
      } catch (error) {
        console.error('Agent speech failed', error);
        unheardMarks.delete(markName); // its mark will never be sent
        // Queued behind this one, not awaited: awaiting the queue from inside it would wait forever.
        if (!isFallback) void speak(SPEECH_FAILED_MESSAGE, true);
        return undefined;
      }
    });
    speechQueue = spoken;
    return spoken;
  }

  // Turns run one at a time per call, so a slow OpenAI reply can't let an older turn overwrite a newer one.
  let turnQueue = Promise.resolve();
  // The first hazard always gets the emergency message, whatever state the call is in (escalated and completed can't change).
  let emergencyAnnounced = false;

  async function handleTurn(finalText: string, confidence: number | undefined, callerStoppedAt: number) {
    try {
      turnSequence += 1;
      // Saving is logged on failure, never allowed to stop the reply: a database blip must not silence an emergency.
      if (database && callSid) {
        await insertCapturedTurn(database, callSid, finalText, turnSequence, confidence)
          .catch(error => console.error('Failed to save caller turn', error));
      }

      const hazard = detectHazard(finalText);
      if (hazard) console.warn(`Hazard keyword (${hazard}) on call ${callSid}; escalating`);

      // Tell the model where the call is, so its question follows the call instead of starting over.
      let context: TurnContext | undefined;
      if (conversationStateManager && callSid) {
        try {
          const current = await conversationStateManager.load(callSid);
          if (current) {
            // The caller ID stays out of the AI's view, or it copies it as the phone number before the caller agrees.
            const knownFacts = { ...current.facts };
            delete knownFacts.callerId;
            delete knownFacts.callerIdDeclined;
            context = {
              state: current.state,
              knownFacts,
              stillNeeded: getRemainingFields(current.state, current.facts),
              agentAsked: nextQuestion(current.state, current.facts)
            };
          }
        } catch (error) {
          console.error('Failed to load conversation state for the turn prompt', error);
        }
      }

      const extraction = await extract(finalText, context);
      metrics.openaiMs.push(extraction.latencyMs);
      metrics.openaiInputTokens += extraction.inputTokens ?? 0;
      metrics.openaiOutputTokens += extraction.outputTokens ?? 0;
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
        }).catch(error => console.error('Failed to save turn decision', error));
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
          if (isUsNumber(from)) extractedFacts.callerId = from;
          if (hazard) {
            extractedFacts.hazard = hazard;
            extractedFacts.urgency = 'critical';
          }

          updated = await conversationStateManager.processTurn(callSid, {
            suggestedState: hazard ? 'escalated' : extraction.payload.suggestedState,
            extractedFacts,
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
      let reply: string | undefined;
      if (hazard && !emergencyAnnounced) {
        emergencyAnnounced = true;
        reply = transferCall ? EMERGENCY_TRANSFER_MESSAGE : EMERGENCY_MESSAGE;
      } else if (justEscalated) reply = transferCall ? HUMAN_TRANSFER_MESSAGE : HUMAN_REQUEST_MESSAGE;
      else if (!updated || misunderstood) reply = extraction.payload.nextQuestion;
      else if (!(updated.state === 'completed' && context?.state === 'completed')) reply = nextQuestion(updated.state, updated.facts);
      if (reply) {
        // Response time is what the caller feels: from when they stopped talking to when the reply goes out.
        const turn = turnSequence;
        const spoken = speak(reply);
        if (reply === EMERGENCY_TRANSFER_MESSAGE || reply === HUMAN_TRANSFER_MESSAGE) void spoken.then(() => transferToPerson());
        void spoken.then(sentAt => {
          if (!sentAt) return;
          metrics.responseMs.push(sentAt - callerStoppedAt);
          const stt = metrics.speechToTextMs.at(-1);
          console.log(`Turn ${turn} timing: speech-to-text ${Math.round(stt ?? 0)} ms, AI ${extraction.latencyMs} ms, reply sent ${Math.round(sentAt - callerStoppedAt)} ms after the caller stopped`);
        });
        await conversationStateManager?.saveAgentQuestion(callSid, reply)
          .catch(error => console.error('Failed to save the agent question', error));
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
      // Not awaited: a slow Make webhook must not hold up the caller's next turn.
      if (config.makeWebhookUrl && config.makeWebhookSecret) {
        void postToMake(config.makeWebhookUrl, config.makeWebhookSecret, event)
          .catch(error => console.error('Make webhook failed', error));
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
  // The caller's turn ends when Deepgram hears 500 ms of silence (speech_final) or, as a backup, an utterance end.
  let turnConfidence: number | undefined; // lowest confidence of the pieces, so one unclear piece isn't hidden
  let callerStoppedAt = 0;
  function endTurn() {
    const finalText = buffer.take();
    if (!finalText) return;
    const confidence = turnConfidence;
    const stoppedAt = callerStoppedAt;
    turnConfidence = undefined;
    metrics.speechToTextMs.push(Date.now() - stoppedAt);
    if (confidence !== undefined) metrics.confidences.push(confidence);
    turnQueue = turnQueue.then(() => handleTurn(finalText, confidence, stoppedAt));
  }
  dg.on('Results', (message: unknown) => {
    const payload = message as {
      channel?: { alternatives?: Array<{ transcript?: string; confidence?: number }> };
      is_final?: boolean;
      speech_final?: boolean;
      start?: number;
      duration?: number;
    };
    const alternative = payload.channel?.alternatives?.[0];
    const transcript = alternative?.transcript?.trim();
    if (transcript) {
      // Interim results arrive within a few hundred ms of the caller speaking, so react to those, not finals.
      stopSpeaking();
      // A final result is one finished piece of the caller's turn; collect pieces until they stop talking.
      if (payload.is_final) {
        buffer.append(transcript);
        metrics.callerSpeakingSeconds += payload.duration ?? 0;
        if (alternative?.confidence !== undefined) turnConfidence = Math.min(turnConfidence ?? 1, alternative.confidence);
        // Deepgram reports where the words sit in the audio stream; the caller stopped talking at start + duration.
        callerStoppedAt = audioStartedAt + ((payload.start ?? 0) + (payload.duration ?? 0)) * 1000;
      }
    }
    if (payload.speech_final) endTurn();
  });
  dg.on('UtteranceEnd', endTurn);
  dg.on('error', (error: unknown) => console.error('Deepgram error', error));
  // Deepgram dropped while the call is live (we call dg.finish() only when the call is already over).
  dg.on('close', () => {
    if (callEnded || !callSid || twilioSocket.readyState !== twilioSocket.OPEN) return;
    console.error(`Call ${callSid}: speech-to-text connection closed mid-call`);
    void (async () => {
      await turnQueue; // a turn already heard replies first, so the goodbye is the last thing said
      if (transferCall && !transferredTo) {
        await speak(CANT_HEAR_TRANSFER_MESSAGE);
        await transferToPerson(null);
        if (transferredTo) return;
      }
      await speak(CANT_HEAR_GOODBYE_MESSAGE);
      await waitUntilHeard();
      // No TwiML follows the stream, so closing it ends the call.
      twilioSocket.close();
    })();
  });

  // Once per call, after any turn still in progress has replied: save metrics, the summary, and queue the owner email.
  let callEnded = false;
  function endCallOnce() {
    if (callEnded || !callSid) return;
    callEnded = true;
    const endedAt = Date.now();
    void Promise.all([turnQueue, speechQueue, transfer]).then(async () => {
      const callMetrics = summarizeCallMetrics(metrics, endedAt);
      console.log(`Call ${callSid} metrics: ${JSON.stringify(callMetrics)}`);
      if (!database) return;
      await saveCallMetrics(database, callSid, callMetrics)
        .catch(error => console.error('Failed to save call metrics', error));
      const state = await conversationStateManager?.load(callSid);
      const summary = buildCallSummary({
        from,
        state: state?.state,
        facts: state?.facts,
        missingFields: state ? getRemainingFields(state.state, state.facts) : [],
        transferredTo
      });
      console.log(`Call ${callSid} summary:\n${summary.text}`);
      await finishCall(database, callSid, summary, config.ownerEmail);
    }).catch(error => console.error('Failed to finish call', error));
  }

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
      if (!isValidStreamToken(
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
      from = message.start?.customParameters?.from ?? '';
      to = message.start?.customParameters?.to ?? '';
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
      if (!audioStartedAt) audioStartedAt = Date.now();
      const chunk = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer;
      if (deepgramOpen) dg.send(chunk);
      else if (earlyAudio.length < 500) earlyAudio.push(chunk);
    } else if (message.event === 'mark') {
      if (message.mark?.name) unheardMarks.delete(message.mark.name);
      wakeIfAllHeard();
      console.log(`Caller heard ${message.mark?.name ?? 'an utterance'}`);
    } else if (message.event === 'stop') {
      dg.finish();
      endCallOnce();
    }
  });

  twilioSocket.on('close', () => {
    clearTimeout(startDeadline);
    dg.finish();
    endCallOnce();
  });
});

async function shutdown() {
  stopOutboxWorker?.();
  wss.close();
  server.close(async () => {
    await database?.end();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
