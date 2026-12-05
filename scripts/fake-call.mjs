// Fake Twilio caller: streams audio into /media-stream exactly as Twilio Media Streams would,
// takes turns with the agent, saves a recording of both sides, then prints what the server captured.
// Run the server first (npm run dev).
//
//   npm run fake-call -- "My kitchen sink is leaking" "I'm at 12 Oak Street"
//   npm run fake-call -- --file recording.wav
//   npm run fake-call -- --barge-in "..." "..."   (talks over each reply to test barge-in)
//
// Each quoted sentence is spoken by macOS `say`, followed by a pause so Deepgram ends the turn.
// shortcut: uses macOS `say` and `afconvert` for audio, add ffmpeg if this ever runs off a Mac.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import twilio from 'twilio';
import WebSocket from 'ws';

const SAMPLE_RATE = 8000;
const FRAME_BYTES = 160; // 20 ms of 8 kHz mu-law, the size Twilio sends
const PAUSE_SECONDS = 1.5;
const MULAW_SILENCE = 0xff;

const bargeIn = process.argv.includes('--barge-in');
const args = process.argv.slice(2).filter(arg => arg !== '--barge-in');
if (args.length === 0) {
  console.error('Usage: npm run fake-call -- "sentence one" "sentence two"  |  npm run fake-call -- --file audio.wav');
  process.exit(1);
}

const baseUrl = process.env.FAKE_CALL_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const callSid = `CAfake${randomBytes(13).toString('hex')}`;
const streamSid = `MZfake${randomBytes(13).toString('hex')}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-call-'));

function toMulaw(inputFile) {
  const out = path.join(tmp, `${randomBytes(4).toString('hex')}.wav`);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `ulaw@${SAMPLE_RATE}`, '-c', '1', inputFile, out]);
  const wav = fs.readFileSync(out);
  // Walk the RIFF chunks to the raw audio in "data".
  for (let offset = 12; offset + 8 <= wav.length;) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === 'data') return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  throw new Error(`No audio data found in ${inputFile}`);
}

function sayToMulaw(text) {
  const aiff = path.join(tmp, `${randomBytes(4).toString('hex')}.aiff`);
  execFileSync('say', ['-o', aiff, text]);
  return toMulaw(aiff);
}

const silence = seconds => Buffer.alloc(Math.round(seconds * SAMPLE_RATE), MULAW_SILENCE);
const segments = args[0] === '--file' ? [toMulaw(args[1])] : args.map(sayToMulaw);
fs.rmSync(tmp, { recursive: true, force: true });

const speechSeconds = segments.reduce((total, segment) => total + segment.length, 0) / SAMPLE_RATE;
console.log(`Call ${callSid}: ${segments.length} segment(s), ${speechSeconds.toFixed(1)}s of caller speech`);

// 1. The inbound webhook Twilio calls first.
// Signed like Twilio, over the public URL the server expects (the server rejects unsigned calls).
const inboundParams = { CallSid: callSid, From: '+15555550100', To: '+15555550199' };
const headers = {};
if (process.env.TWILIO_AUTH_TOKEN) {
  const signedUrl = `${(process.env.PUBLIC_BASE_URL ?? baseUrl).replace(/\/+$/, '')}/voice/inbound`;
  headers['X-Twilio-Signature'] = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN, signedUrl, inboundParams);
}
const inbound = await fetch(`${baseUrl}/voice/inbound`, { method: 'POST', headers, body: new URLSearchParams(inboundParams) });
if (!inbound.ok) throw new Error(`/voice/inbound returned ${inbound.status}: ${await inbound.text()}`);
// Pass back the stream parameters the server put in its TwiML, as Twilio does.
const twiml = await inbound.text();
const streamParameters = Object.fromEntries(
  [...twiml.matchAll(/<Parameter name="([^"]+)" value="([^"]*)"\/>/g)].map(([, name, value]) => [name, value])
);

// 2. The Media Stream, paced in real time so Deepgram's turn detection behaves as on a call.
const ws = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/media-stream`);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
const send = message => ws.send(JSON.stringify(message));

// Both sides go on one call timeline (in samples since the stream opened) so the recording sounds like the call.
// Agent audio plays back to back as it arrives, and each mark is echoed once its audio has played, as Twilio does.
const streamOpenedAt = Date.now();
const nowSample = () => Math.round(((Date.now() - streamOpenedAt) * SAMPLE_RATE) / 1000);
const recording = []; // { at, bytes, agent }
const pendingMarks = new Map(); // mark name -> timer that echoes it once played
let clearsReceived = 0;
let agentPlaysUntil = 0; // sample where the agent's queued speech ends
let lastAgentMessageAt = 0;
let marksHeard = 0;
ws.on('message', raw => {
  const message = JSON.parse(raw.toString());
  lastAgentMessageAt = Date.now();
  if (message.event === 'media') {
    const bytes = Buffer.from(message.media.payload, 'base64');
    const at = Math.max(nowSample(), agentPlaysUntil);
    recording.push({ at, bytes, agent: true });
    agentPlaysUntil = at + bytes.length;
  } else if (message.event === 'mark') {
    const playedAt = streamOpenedAt + (agentPlaysUntil * 1000) / SAMPLE_RATE;
    const echo = () => {
      pendingMarks.delete(message.mark.name);
      marksHeard += 1;
      if (ws.readyState === WebSocket.OPEN) send({ event: 'mark', streamSid, mark: message.mark });
    };
    pendingMarks.set(message.mark.name, { timer: setTimeout(echo, Math.max(0, playedAt - Date.now())), echo });
  } else if (message.event === 'clear') {
    // Like Twilio: stop the agent's audio now, and echo the marks of everything that was cut.
    clearsReceived += 1;
    const now = nowSample();
    for (let i = recording.length - 1; i >= 0; i--) {
      const entry = recording[i];
      if (!entry.agent || entry.at + entry.bytes.length <= now) continue;
      if (entry.at >= now) recording.splice(i, 1);
      else entry.bytes = entry.bytes.subarray(0, now - entry.at);
    }
    agentPlaysUntil = now;
    for (const { timer, echo } of [...pendingMarks.values()]) {
      clearTimeout(timer);
      echo();
    }
  }
});

send({ event: 'connected', protocol: 'Call', version: '1.0.0' });
send({
  event: 'start',
  sequenceNumber: '1',
  streamSid,
  start: {
    streamSid,
    callSid,
    accountSid: 'ACfake',
    tracks: ['inbound'],
    customParameters: streamParameters,
    mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: SAMPLE_RATE, channels: 1 }
  }
});

// Like a real caller, listen to the greeting before speaking (up to 10 s).
for (let waited = 0; waited < 10000 && marksHeard === 0; waited += 100) {
  await new Promise(resolve => setTimeout(resolve, 100));
}

// Send caller audio in real time, 20 ms per frame, as a phone line does.
let frameNumber = 0;
async function streamAudio(bytes) {
  recording.push({ at: nowSample(), bytes });
  const startedAt = Date.now();
  for (let offset = 0; offset < bytes.length; offset += FRAME_BYTES) {
    frameNumber += 1;
    send({
      event: 'media',
      sequenceNumber: String(frameNumber + 1),
      streamSid,
      media: {
        track: 'inbound',
        chunk: String(frameNumber),
        timestamp: String((frameNumber - 1) * 20),
        payload: bytes.subarray(offset, offset + FRAME_BYTES).toString('base64')
      }
    });
    const due = startedAt + (offset / FRAME_BYTES + 1) * 20;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, due - Date.now())));
  }
}

// Take turns like a person: say a sentence, then keep the line open (sending silence)
// until the agent's reply has finished playing, up to 10 s.
// With --barge-in, start the next sentence 1 s into each reply instead of waiting for it to finish.
for (const [index, segment] of segments.entries()) {
  const marksBefore = marksHeard;
  await streamAudio(Buffer.concat([segment, silence(PAUSE_SECONDS)]));
  const interrupt = bargeIn && index < segments.length - 1;
  for (let waited = 0; waited < 10000 && marksHeard === marksBefore; waited += 200) {
    if (interrupt && agentPlaysUntil - nowSample() > 0 && waited >= 200) {
      await streamAudio(silence(1));
      break;
    }
    await streamAudio(silence(0.2));
  }
}

// Stay on the line until the agent has been quiet for 6 s after we stopped talking (up to 30 s),
// which covers one AI decision plus speech synthesis, so its last reply is heard.
const callerDoneAt = Date.now();
const quietFor = () => Date.now() - Math.max(lastAgentMessageAt, callerDoneAt);
for (let waited = 0; waited < 30000 && (quietFor() < 6000 || nowSample() < agentPlaysUntil); waited += 250) {
  await new Promise(resolve => setTimeout(resolve, 250));
}
send({ event: 'stop', streamSid, stop: { callSid, accountSid: 'ACfake' } });
ws.close();

// Decode both sides from mu-law, mix them, and save a 16-bit WAV of the whole call.
const ulawToLinear = byte => {
  const u = ~byte & 0xff;
  const magnitude = ((((u & 0x0f) << 3) + 0x84) << ((u >> 4) & 0x07)) - 0x84;
  return u & 0x80 ? -magnitude : magnitude;
};
const totalSamples = Math.max(...recording.map(({ at, bytes }) => at + bytes.length));
const mixed = new Int32Array(totalSamples);
for (const { at, bytes } of recording) {
  for (let i = 0; i < bytes.length; i++) mixed[at + i] += ulawToLinear(bytes[i]);
}
const pcm = Buffer.alloc(totalSamples * 2);
mixed.forEach((sample, i) => pcm.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i * 2));
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); // 1 = PCM
header.writeUInt16LE(1, 22); header.writeUInt32LE(SAMPLE_RATE, 24); header.writeUInt32LE(SAMPLE_RATE * 2, 28);
header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
const wavPath = path.join(os.tmpdir(), `${callSid}.wav`);
fs.writeFileSync(wavPath, Buffer.concat([header, pcm]));
const agentSpoke = recording.some(entry => entry.agent);
if (clearsReceived > 0) console.log(`The agent stopped talking ${clearsReceived} time(s) when interrupted.`);
console.log(`Call recording (both sides): ${(totalSamples / SAMPLE_RATE).toFixed(1)}s. Listen with: afplay ${wavPath}`);
if (!agentSpoke) console.log('The agent sent no audio. Check the server log for "Agent speech failed".');

// 3. Report what was captured, once every turn has its AI decision.
if (!process.env.DATABASE_URL) {
  console.log('DATABASE_URL is not set, so there is nothing to report. Check the server log.');
  process.exit(0);
}
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const count = async table => (await db.query(
  `SELECT count(*)::int AS n FROM ${table} t JOIN calls c ON c.id = t.call_id WHERE c.twilio_call_sid = $1`, [callSid]
)).rows[0].n;

let turns = 0;
for (let waited = 0; waited < 20000; waited += 500) {
  await new Promise(resolve => setTimeout(resolve, 500));
  turns = await count('call_turns');
  if (turns > 0 && turns === await count('call_decisions')) break;
}

const { rows } = await db.query(`
  SELECT t.sequence, t.text, d.urgency, d.next_question, d.latency_ms, d.prompt_version
  FROM call_turns t
  JOIN calls c ON c.id = t.call_id
  LEFT JOIN call_decisions d ON d.call_id = t.call_id AND d.turn_sequence = t.sequence
  WHERE c.twilio_call_sid = $1
  ORDER BY t.sequence`, [callSid]);
const state = (await db.query(`
  SELECT cs.state, cs.facts, cs.missing_fields, c.status
  FROM conversation_states cs JOIN calls c ON c.id = cs.call_id
  WHERE c.twilio_call_sid = $1`, [callSid])).rows[0];
// The server saves call metrics once the call ends and any last reply has gone out.
let callMetrics;
for (let waited = 0; waited < 10000 && !callMetrics; waited += 500) {
  callMetrics = (await db.query(`
    SELECT m.* FROM call_metrics m JOIN calls c ON c.id = m.call_id WHERE c.twilio_call_sid = $1`, [callSid])).rows[0];
  if (!callMetrics) await new Promise(resolve => setTimeout(resolve, 500));
}
await db.end();

if (rows.length === 0) console.log('No turns captured. Check the server log for Deepgram errors.');
for (const row of rows) {
  console.log(`\nTurn ${row.sequence}: "${row.text}"`);
  console.log(`  urgency ${row.urgency ?? '(no decision yet)'}, ${row.latency_ms ?? '?'} ms, ${row.prompt_version ?? ''}`);
  console.log(`  AI would ask: ${row.next_question ?? ''}`);
}
if (callMetrics) {
  const m = callMetrics;
  console.log(`\nTiming per turn (average): speech-to-text ${m.deepgram_latency_ms} ms, AI ${m.openai_latency_ms} ms, speech ${m.tts_latency_ms} ms`);
  console.log(`Reply after caller stopped talking: average ${m.response_latency_ms} ms, slowest ${m.max_response_latency_ms} ms (goal: under 2500)`);
  console.log(`Usage: ${m.duration_seconds}s call, ${m.turn_count} turns, ${m.openai_input_tokens}/${m.openai_output_tokens} AI tokens in/out, ${m.tts_characters} new speech characters, ${m.interruption_count} interruptions`);
  console.log(`Estimated cost: USD ${Number(m.cost_estimate_usd).toFixed(4)} (assumed list prices)`);
}
if (state) {
  console.log(`\nCall status: ${state.status}, conversation state: ${state.state}`);
  console.log(`Still missing: ${state.missing_fields.join(', ') || 'nothing'}`);
  console.log('Facts:', JSON.stringify(state.facts));
}
