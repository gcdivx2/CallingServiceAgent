# Project Workbook

Tracks progress against the slice plan in `design/project-design.md` section 8.

## Status

- **Updated:** 2026-12-04
- **Current slice:** Slice 1, first call
- **Repository:** `gcdivx2/CallingServiceAgent` (code moved from `gcdivx2/ai-playground` with history)

## Slice 1 progress

- [ ] (partial) 1. Setup: local PostgreSQL 18 and Node 26 done, server starts; still to do: Twilio number, tunnel, Twilio signature validation, Twilio fallback URL, A2P 10DLC registration submitted
- [x] 2. Stream connects: call row on start, stop and close handled
- [x] 3. Hearing: Deepgram Nova-2 streaming, final transcripts stored as turns (endpointing not yet tuned)
- [ ] 4. Speaking: Deepgram Aura greeting sent back over the WebSocket, mark events
- [ ] (partial) 5. One AI turn: structured decision and state machine work; spoken text is not first in the schema yet
- [ ] (partial) 6. Fact capture: facts persisted per turn; no end-of-call summary yet
- [ ] 7. Owner notification: outbox worker sends the summary (currently posts each turn to Make instead)
- [ ] (partial) 8. Escalation basics: keyword hazard check escalates from any state (done); transfer to a person not started
- [ ] (partial) 9. Metrics: OpenAI latency and tokens recorded; no STT/TTS latency or per-call cost

## Known issues to fix before test calls

1. The Make event (now optional) sends empty `from` and `to` (the database row does have them from the inbound webhook).
2. The AI picks its own next question from the context it is given, so it can still skip ahead (on turn 1 of a fake call it asked for the name before the address). If this persists, have the state machine choose the next field and let the model only phrase it.
3. OpenAI decisions take about 1.5-2.9 s per turn in fake calls, close to the whole 2.5 s first-response budget before STT and TTS.
4. The `assess_urgency` step never asks anything: OpenAI must return an urgency every turn (default `normal`), so urgency is always filled from the first turn.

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
OPENAI_MODEL=gpt-4o-mini
MAKE_WEBHOOK_URL=
MAKE_WEBHOOK_SECRET=
TWILIO_AUTH_TOKEN=
DATABASE_URL=
PGSSLMODE=require
DB_POOL_MAX=10
PORT=3000
```

## Deferred environment tasks

- [x] Install local PostgreSQL on the new Mac (PostgreSQL 18 via Homebrew).
- [x] Create and migrate the local `calling_service_agent` database.
- Complete Twilio account setup and purchase a test number.
- Configure a public development URL for Twilio webhooks.
- Run end-to-end Twilio, Deepgram, OpenAI, and TTS calls.
- Configure Render Beta and Production environments.
