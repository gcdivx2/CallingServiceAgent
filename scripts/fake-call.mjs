// Fake Twilio caller: streams audio into /media-stream exactly as Twilio Media Streams would,
// saves what the agent says back to a WAV file, then prints what the server captured.
// Run the server first (npm run dev).
//
//   npm run fake-call -- "My kitchen sink is leaking" "I'm at 12 Oak Street"
//   npm run fake-call -- --file recording.wav
//
// Each quoted sentence is spoken by macOS `say`, followed by a pause so Deepgram ends the turn.
// shortcut: uses macOS `say` and `afconvert` for audio, add ffmpeg if this ever runs off a Mac.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import WebSocket from 'ws';

const SAMPLE_RATE = 8000;
const FRAME_BYTES = 160; // 20 ms of 8 kHz mu-law, the size Twilio sends
const PAUSE_SECONDS = 1.5;
const MULAW_SILENCE = 0xff;

const args = process.argv.slice(2);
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
const audio = Buffer.concat(segments.flatMap(segment => [segment, silence(PAUSE_SECONDS)]).concat(silence(1)));
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`Call ${callSid}: ${segments.length} segment(s), ${(audio.length / SAMPLE_RATE).toFixed(1)}s of audio`);

// 1. The inbound webhook Twilio calls first.
const inbound = await fetch(`${baseUrl}/voice/inbound`, {
  method: 'POST',
  body: new URLSearchParams({ CallSid: callSid, From: '+15555550100', To: '+15555550199' })
});
if (!inbound.ok) throw new Error(`/voice/inbound returned ${inbound.status}`);

// 2. The Media Stream, paced in real time so Deepgram's turn detection behaves as on a call.
const ws = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/media-stream`);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
const send = message => ws.send(JSON.stringify(message));

// Collect the agent's speech and echo each mark once its audio would have finished playing, as Twilio does.
const agentAudio = [];
let unplayedBytes = 0;
let playbackEndsAt = Date.now();
let lastAgentMessageAt = 0;
let marksHeard = 0;
ws.on('message', raw => {
  const message = JSON.parse(raw.toString());
  lastAgentMessageAt = Date.now();
  if (message.event === 'media') {
    const bytes = Buffer.from(message.media.payload, 'base64');
    agentAudio.push(bytes);
    unplayedBytes += bytes.length;
  } else if (message.event === 'mark') {
    playbackEndsAt = Math.max(Date.now(), playbackEndsAt) + (unplayedBytes / SAMPLE_RATE) * 1000;
    unplayedBytes = 0;
    setTimeout(() => {
      marksHeard += 1;
      if (ws.readyState === WebSocket.OPEN) send({ event: 'mark', streamSid, mark: message.mark });
    }, playbackEndsAt - Date.now());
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
    customParameters: { callSid },
    mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: SAMPLE_RATE, channels: 1 }
  }
});

// Like a real caller, listen to the greeting before speaking (up to 10 s).
for (let waited = 0; waited < 10000 && marksHeard === 0; waited += 100) {
  await new Promise(resolve => setTimeout(resolve, 100));
}

const startedAt = Date.now();
for (let chunk = 0; chunk * FRAME_BYTES < audio.length; chunk++) {
  const frame = audio.subarray(chunk * FRAME_BYTES, (chunk + 1) * FRAME_BYTES);
  send({
    event: 'media',
    sequenceNumber: String(chunk + 2),
    streamSid,
    media: { track: 'inbound', chunk: String(chunk + 1), timestamp: String(chunk * 20), payload: frame.toString('base64') }
  });
  const due = startedAt + (chunk + 1) * 20;
  await new Promise(resolve => setTimeout(resolve, Math.max(0, due - Date.now())));
}

// Stay on the line until the agent has been quiet for 6 s after we stopped talking (up to 30 s),
// which covers one AI decision plus speech synthesis, so its last reply is heard.
const callerDoneAt = Date.now();
const quietFor = () => Date.now() - Math.max(lastAgentMessageAt, callerDoneAt);
for (let waited = 0; waited < 30000 && (quietFor() < 6000 || Date.now() < playbackEndsAt); waited += 250) {
  await new Promise(resolve => setTimeout(resolve, 250));
}
send({ event: 'stop', streamSid, stop: { callSid, accountSid: 'ACfake' } });
ws.close();

if (agentAudio.length > 0) {
  const data = Buffer.concat(agentAudio);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(7, 20); // 7 = mu-law
  header.writeUInt16LE(1, 22); header.writeUInt32LE(SAMPLE_RATE, 24); header.writeUInt32LE(SAMPLE_RATE, 28);
  header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  const wavPath = path.join(os.tmpdir(), `${callSid}-agent.wav`);
  fs.writeFileSync(wavPath, Buffer.concat([header, data]));
  console.log(`Agent audio: ${(data.length / SAMPLE_RATE).toFixed(1)}s saved. Listen with: afplay ${wavPath}`);
} else {
  console.log('The agent sent no audio. Check the server log for "Agent speech failed".');
}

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
await db.end();

if (rows.length === 0) console.log('No turns captured. Check the server log for Deepgram errors.');
for (const row of rows) {
  console.log(`\nTurn ${row.sequence}: "${row.text}"`);
  console.log(`  urgency ${row.urgency ?? '(no decision yet)'}, ${row.latency_ms ?? '?'} ms, ${row.prompt_version ?? ''}`);
  console.log(`  AI would ask: ${row.next_question ?? ''}`);
}
if (state) {
  console.log(`\nCall status: ${state.status}, conversation state: ${state.state}`);
  console.log(`Still missing: ${state.missing_fields.join(', ') || 'nothing'}`);
  console.log('Facts:', JSON.stringify(state.facts));
}
