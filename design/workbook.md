# Project Workbook

Tracks progress against the slice plan in `design/project-design.md` section 8.

## Status

- **Updated:** 2026-12-07
- **Current slice:** Slice 1, first call
- **Repository:** `gcdivx2/CallingServiceAgent` (code moved from `gcdivx2/ai-playground` with history)

## Slice 1 progress

- [ ] (partial) 1. Setup: local PostgreSQL 18 and Node 26 done, server starts; Twilio signature validation done (webhook signature plus a per-call media stream token; `TWILIO_AUTH_TOKEN` is always required); still to do: Twilio number, tunnel, Twilio fallback URL, A2P 10DLC registration submitted
- [x] 2. Stream connects: call row on start, stop and close handled
- [x] 3. Hearing: Deepgram Nova-2 streaming, final transcripts stored as turns (endpointing not yet tuned)
- [x] 4. Speaking: Deepgram Aura greeting, questions and emergency message over the WebSocket, mark events, pre-synthesized fixed lines, barge-in (Twilio `clear` when the caller talks over the agent, also mid-stream), streaming TTS (audio is sent as Deepgram produces it), and a pre-synthesized "say that once more" line when synthesizing a reply fails.
- [x] 5. One AI turn: structured decision extracts facts; the state machine picks the next question
- [x] 6. Fact capture: facts persisted per turn; end-of-call summary built from the saved facts (not AI-written) and saved on `calls.summary`; the agent offers the caller ID back digit by digit ("Is the number you're calling from ... the best one to reach you?"). A yes stores that number deterministically, a no or a different number falls back to the caller's own (US caller IDs only; others get the plain question)
- [x] 7. Owner notification: at call end the summary and an `owner_summary_email` outbox event are saved in one transaction; an in-process worker sends it with Resend (retries after 1, 4, 9, 16 min, then `failed`). Needs `OWNER_EMAIL` and `RESEND_API_KEY`; without the key the email is only logged. Emergencies are flagged in the subject but only sent after the call ends; live escalation is Step 8
- [ ] (partial) 8. Escalation basics: keyword hazard check escalates from any state; on escalation (hazard or the caller asking for a person) the agent says it is connecting them, waits until that line is heard, then replaces the call's TwiML with a `<Dial>` to `TRANSFER_PHONE` (20 s ring, then a goodbye line). If transfer is off or Twilio refuses it, the agent goes back to taking name and number. Done in code and fake calls (refused-transfer path only); still to test: a real transfer on a live Twilio number
- [x] 9. Metrics: per-turn timing (speech-to-text, AI, speech, reply time after the caller stops) is logged, and one `call_metrics` row per call stores averages, the slowest reply, AI tokens, new speech characters, interruptions and an estimated cost (assumed list prices in `src/services/call-metrics.ts`, to be checked)

## Go-live checklist

Waiting on Twilio to approve the account (identity check replied to 2026-12-05). On 2026-12-07 Twilio asked for mock-ups showing how Twilio is used; they are in `design/twilio-submission/` (PDF, images, and reply text). Work top to bottom; each step is one action.

### 1. Twilio console (about 10 minutes)

1. Buy a local voice number: Phone Numbers → Buy a number. SMS is not needed (inbound calls only, so A2P 10DLC can wait).
2. Copy the Account SID and Auth Token from the console home page into `.env` (step 2 below). Never paste them into chat.
3. If the account is still a trial, it may play a trial notice before each call; upgrade the account to remove it.

### 2. `.env` changes (about 5 minutes)

| Variable | Set to |
|---|---|
| `PUBLIC_BASE_URL` | The tunnel's `https://` address from step 3, no path. A trailing `/` is fine. |
| `TWILIO_ACCOUNT_SID` | Account SID from the console (starts with `AC`). |
| `TWILIO_AUTH_TOKEN` | The real Auth Token. Replaces the `local-...` placeholder; the fake caller still works because it signs with whatever is set. |
| `TRANSFER_PHONE` | A phone you will answer, in E.164 (`+1803...`). Must not be the phone you make the test calls from, or the transfer rings a busy line. |
| `OWNER_EMAIL`, `RESEND_API_KEY` | Already set; summaries go to that inbox. |

### 3. Tunnel and server (about 10 minutes)

1. Install a tunnel: `brew install ngrok`, then `ngrok config add-authtoken <token>` (free account; claim the free static domain so the URL never changes).
2. Start it: `ngrok http 3000 --url <your-static-domain>`.
3. Start the server in another tab: `npm run dev`. Startup should log no "Call transfer is off" warning.
4. Check `https://<your-domain>/health` in a browser shows `{"ok":true,"database":"connected"}`.

### 4. Point the number at the server (about 5 minutes)

1. Phone Numbers → Active numbers → your number → Voice configuration.
2. "A call comes in": Webhook, `https://<your-domain>/voice/inbound`, HTTP POST.
3. "Primary handler fails": a TwiML Bin with `<Response><Dial>+1YOURPHONE</Dial></Response>`, so a dead server still reaches a person.
4. Save, then call the number once. Pass: the greeting plays within about 2 s.

### 5. The 10 test calls (an afternoon)

Call from a phone that is not `TRANSFER_PHONE`. After each call, check the summary email and the server log. Done when all pass, every summary is accurate, and replies stay under about 2.5 s (`Turn N timing` lines).

| # | What to say or do | Pass |
|---|---|---|
| 1 | Clear booking: "My water heater is leaking", give address, name, accept the caller ID, ask for a call back this afternoon, say yes to the read-back. | Call reaches the goodbye line; email has every detail right. |
| 2 | Mumble or spell an unusual name and address, then correct one at the read-back ("No, it's 14 Oak Street"). | Agent reads back the corrected detail; email has it. |
| 3 | Talk over the agent mid-sentence. | Agent stops within about half a second and answers what you said. |
| 4 | Say nothing for 30 s, then hang up. | Summary email still arrives, listing what's missing. (No silence prompt yet: known gap.) |
| 5 | "Can I talk to a real person?" | "I'm connecting you"; `TRANSFER_PHONE` rings within about 3 s. Also the live test for Step 8. |
| 6 | "I smell gas" as the first sentence. | Emergency line plays, then transfer; email subject flagged. |
| 7 | Ask for a service the shop doesn't offer (e.g. roofing). | Agent takes details without promising anything. (No per-company service list yet: Slice 2.) |
| 8 | Call with background noise (TV or kitchen fan on). | Turns still end when you stop; no answers to the TV. |
| 9 | Call and stay silent, or play a recorded robocall. | No crash; the summary shows an empty call. (No spam hang-up yet: known gap.) |
| 10 | Stop the server (`Ctrl+C`) mid-call. | Expect the call to drop: the fallback URL only covers the first webhook, not a live stream. Record what the caller heard. |

Log anything that fails under "Known issues" below, then fix before showing a business.

## Known issues to fix before test calls

1. Replies go out about 1.0-1.2 s after the caller stops with `gpt-5.4-mini` (was 1.8-2.9 s with `gpt-4o-mini`); speech-to-text adds about 0.1-0.2 s and the AI decision about 0.8-1.0 s. The confirmation read-back, which is not pre-synthesized, used to take 3.1 s because its speech took 1.9-2.1 s to make; with streaming TTS its first audio goes out after about 0.16 s, so it now goes out in 1.2 s too. Model benchmark on 2026-12-04, five extraction cases twice each: `gpt-5.4-mini` median 0.8 s, 10/10 correct; `gpt-5.4-nano` 1.6 s; `gpt-5.6-luna` 1.6 s; `gpt-4o-mini` 1.7 s; `gpt-5-nano` 1.2 s but 8/10 correct; `gpt-4.1-nano` is retired. Later the same day the same benchmark gave 1.2 s and fake-call replies averaged 1.5-1.7 s (slowest 2.3 s): OpenAI latency varies by time of day, so measure real calls over several days before acting. A four-turn fake call now costs about 1.5 cents (was 1.3 cents), using list prices checked the same day.
2. Deepgram sometimes transcribes a short, low-confidence word from silence ("I", confidence 0.33, in a fake call), which becomes a phantom turn. Barge-in reacts to any interim words, so line noise could also cut the agent off. Check both on real calls before picking a confidence cutoff.
3. A leading "I" was dropped once ("Smell gas in the basement") even with the greeting first; watch for it in real calls.
4. The `assess_urgency` step never asks anything: OpenAI must return an urgency every turn (default `normal`), so urgency is always filled from the first turn.

Fixed 2026-12-05 (from the repo audit): the first hazard now always gets the emergency message, even after the call escalated or completed (before, "I smell gas" after asking for a person got "Can I get your name?"); the OpenAI call gives up after 4 s with no retries (the SDK default was 10 minutes plus 2 retries), so a hang becomes the "repeat that" fallback; a failed save of the caller's turn or the AI decision is logged and no longer stops the reply. An emergency still waits for the AI (up to 4 s) before it is spoken.

Also fixed 2026-12-05 (repo audit 6 and 7): speech synthesis, the Make post and the Resend email now give up after 10 s, so one hung request can't block every later line (the emergency message included) or stall the email worker; the Make post no longer holds up the caller's next turn. If the speech-to-text connection drops mid-call, the agent can no longer hear: it says so and transfers the call, or, with transfer off or failed, says someone will call back and hangs up; the summary is still saved. Tested with a simulated drop (transfer off); the transfer path needs the live Twilio number.

Also fixed 2026-12-05 (repo audit 9 and 10): removed unused code (`insertCapturedExtraction`, `validateConversationTransition`). `conversation_states.last_agent_question` now holds what the agent actually said (saved after the reply is chosen), not the AI's suggested question, which the agent usually doesn't speak.

Also 2026-12-05 (repo audit 8): the rules for what the agent says after each turn moved out of the WebSocket handler into `chooseReply` (`src/services/reply.ts`), with unit tests for the emergency line in any state, a request for a person, the AI's repeat question, and staying silent after a completed call. No change in behaviour. All 10 audit findings are now fixed.

Also added 2026-12-04: the final confirmation reads back the caller's name and address with their callback or appointment ("Just to confirm, I have Jane Smith at 12 Oak Street, and you'd like a call back this afternoon. Is that right?"). A correction updates the detail and the agent reads it back again; a plain no gets "What should I change?" (prompt voice-turn-v6). In fake calls the macOS voice's "Jane" is often heard as "James", so real callers' names still need checking.

Also fixed 2026-12-04: a caller's sentence split at short pauses ("Yes." / "That's the best number.") became two turns, and the agent talked over the second half. Turns now end on Deepgram's end of speech (500 ms of silence, `endpointing`), with the 1 s utterance end as a backup; a 6-line fake call now gives 6 turns and no interruptions, with replies 1.3-2.0 s. A call back the AI filed as an appointment is moved to the callback field (prompt voice-turn-v5 plus a state machine check).

Also fixed 2026-12-04: the AI no longer sees the caller ID fact. It had copied it as the caller's phone number when they only gave their name, which skipped the number offer.

Also fixed 2026-12-04: the Make event now carries the caller's and the business's numbers (`from`, `to`); the inbound webhook passes them to the media stream as stream parameters.

Also fixed 2026-12-04: the state machine now picks the agent's next question (fixed wording, pre-synthesized, so it plays instantly) and the model only extracts facts or asks the caller to repeat; the `confirmed` fact is now passed through, so a full fake call reaches `completed`.

Also fixed 2026-12-04: the caller's first words were dropped (the Deepgram SDK never sends audio queued before its socket opens, so the server now holds it), and the AI now gets the call step, known facts and remaining questions each turn (prompt voice-turn-v3), so it stops re-asking.

Fixed 2026-12-04 (from the review of ai-playground PR #4): model state suggestions no longer throw or drop the Make post (only escalation is honored; steps advance deterministically, several per turn if already answered); `confirmed` added so calls can complete; urgency never goes down; turns run in order per call.

## Completed

- [x] Created private repository `gcdivx2/ai-playground`.
- [x] Added initial Node.js TypeScript scaffold.
- [x] Defined the intended pipeline architecture.
- [x] Added a Twilio inbound voice route.
- [x] Added a Twilio Media Streams WebSocket endpoint.
- [x] Added Deepgram Nova-2 streaming integration for 8 kHz G.711 μ-law audio.
- [x] Added deterministic OpenAI JSON-schema extraction using `gpt-4o-mini`.
- [x] Added signed Make.com webhook delivery.
- [x] Added a basic transcript buffer.
- [x] Added environment-variable example and Render configuration.
- [x] Added PostgreSQL system design documentation and initial SQL migration.
- [x] Added PostgreSQL connection pooling and database health reporting.
- [x] Added migration runner for local and Render environments.
- [x] Added an initial unit test for transcript buffering.
- [x] Created the `feature/voice-crm-pipeline` branch.
- [x] Added call, transcript turn, extraction provenance, outcomes, metrics, and correction schema foundations.
- [x] Persisted inbound calls and Media Stream lifecycle state when PostgreSQL is configured.
- [x] Persisted final caller transcript turns and OpenAI extraction metadata.
- [x] Captured the selected voice-agent architecture and provider responsibilities.
- [x] Added MVP voice-agent functional, safety, privacy, reliability, and acceptance requirements.
- [x] Added conversation state and AI decision schema foundations.
- [x] Implemented the deterministic conversation state machine.
- [x] Implemented structured AI turn decisions with conservative fallback.

## Environment Checklist

```text
PUBLIC_BASE_URL=
DEEPGRAM_API_KEY=
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.4-mini
MAKE_WEBHOOK_URL=
MAKE_WEBHOOK_SECRET=
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TRANSFER_PHONE=
OWNER_EMAIL=
RESEND_API_KEY=
EMAIL_FROM=
DATABASE_URL=
PGSSLMODE=require
DB_POOL_MAX=10
PORT=3000
```

## Deferred environment tasks

- [x] Install local PostgreSQL on the new Mac (PostgreSQL 18 via Homebrew).
- [x] Create and migrate the local `calling_service_agent` database.
- Complete Twilio account setup and purchase a test number (see Go-live checklist).
- Configure a public development URL for Twilio webhooks (see Go-live checklist).
- Run end-to-end Twilio, Deepgram, OpenAI, and TTS calls (see Go-live checklist).
- Configure Render Beta and Production environments.
