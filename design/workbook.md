# Project Workbook

This document tracks implementation progress for the Twilio → Deepgram → OpenAI → Make → GoHighLevel voice pipeline.

## Status

- **Updated:** 2026-11-27
- **Current phase:** Foundation and repository setup
- **Active implementation branch:** `feature/conversation-state-machine`
- **Primary target branch:** `main`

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

## In Progress

- [ ] Review and merge the implementation branch.
- [ ] Complete provider setup and end-to-end testing.
- [ ] Finalize Twilio configuration.

## Next Actions

### 1. Repository readiness

- [ ] Open a pull request from `feature/voice-crm-pipeline` to `main`.
- [ ] Review generated files for dependency and SDK compatibility.
- [ ] Add missing test coverage for Twilio media frames and webhook payloads.
- [ ] Add CI for install, lint, build, and tests.

### 2. Twilio setup

- [ ] Create or choose a Twilio account.
- [ ] Purchase or provision a Voice-enabled phone number.
- [ ] Deploy the Node.js service to a public HTTPS host.
- [ ] Set `PUBLIC_BASE_URL` to the public origin.
- [ ] Configure Twilio's inbound voice webhook:
  - **Method:** `POST`
  - **URL:** `https://YOUR_PUBLIC_DOMAIN/voice/inbound`
- [ ] Configure Media Streams to use G.711 μ-law and 8 kHz.
- [ ] Set `TWILIO_AUTH_TOKEN` and validate Twilio request signatures.

### 3. Provider configuration

- [ ] Set `DEEPGRAM_API_KEY`.
- [ ] Set `OPENAI_API_KEY`.
- [ ] Set `MAKE_WEBHOOK_URL`.
- [ ] Set `MAKE_WEBHOOK_SECRET`.
- [ ] Verify the Make webhook accepts signed payloads.
- [ ] Create and test the GoHighLevel REST mutation.

### 4. Reliability and security

- [ ] Add Twilio signature validation.
- [ ] Validate Make webhook signatures on the receiving side.
- [ ] Store caller metadata captured by Twilio's `start` event.
- [ ] Redact secrets and sensitive transcript data from logs.
- [ ] Add retries with bounded exponential backoff.
- [ ] Add an idempotency store for call and transcript events.
- [ ] Add dead-letter handling for failed CRM mutations.
- [ ] Add health checks for Deepgram, OpenAI, and Make dependencies.
- [ ] Add per-call limits and cleanup for stale WebSocket sessions.

### 5. End-to-end validation

- [ ] Place a test call into the Twilio number.
- [ ] Confirm Twilio media frames reach `/media-stream`.
- [ ] Confirm raw base64-decoded μ-law audio reaches Deepgram.
- [ ] Confirm transcript finalization produces structured OpenAI JSON.
- [ ] Confirm Make receives the signed event.
- [ ] Confirm GoHighLevel receives the CRM mutation.
- [ ] Test stop, reconnect, silence, and duplicate-interim scenarios.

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

## Key Decisions and Risks

- Twilio forwards base64-encoded μ-law frames; implementation currently decodes and sends raw bytes to Deepgram.
- Deepgram SDK/API behavior must be verified against the installed dependency version.
- OpenAI extraction occurs from final transcript chunks and may need aggregation at conversation end.
- Make should not contain secrets in URLs or browser-visible payload fields.
- GoHighLevel mutations require explicit field mapping and deduplication rules.
- Twilio signature validation is still required before production use.

## Decisions Needed

- Which hosting platform will run the service?
- What GoHighLevel object is the target: contact, opportunity, task, note, or custom object?
- Should one CRM mutation occur at conversation end or after each finalized turn?
- Which call data is required for consent, retention, and audit logging?
- What OpenAI model budget and latency limits should apply?

## Voice Agent Next Implementation

- [x] Implement inbound phone-number company routing and Twilio signature validation.
- [x] Implement the deterministic conversation state machine.
- [x] Replace chunk extraction with one JSON decision per final caller turn.
- [ ] Add allowlisted service, customer, property, callback, and escalation tools.
- [ ] Add Deepgram Aura TTS and short spoken response playback.
- [ ] Add provider fallback and human escalation behavior.
- [ ] Add transcript, decision, state, outcome, and metric integration tests.

## Ordered Voice Agent Implementation Backlog

Implementation priority is ordered below. Items 1–5 are intended to make progress without Twilio account setup or local PostgreSQL installation.

### 1. Implement the deterministic conversation state machine — P0

- Define greeting, service, location, caller details, urgency, next step, confirmation, completion, and escalation states.
- Define allowed transitions and terminal states.
- Define persisted state fields for extracted facts, missing fields, current question, awaiting field, turn count, prompt version, and model.
- Reject invalid or skipped transitions.
- Prevent concurrent response processing for the same call.
- Reload state safely after process restart or provider reconnect.

### 2. Implement the structured AI turn decision contract — P0

- Replace CRM-only chunk extraction with one schema-constrained decision per final caller turn.
- Decision fields: intent, urgency, next question, extracted facts, missing fields, suggested action, human requirement, confidence, and prompt version.
- Use JSON Schema-constrained OpenAI output.
- Validate enum values and required fields in application code.
- Persist model, prompt version, latency, token usage, cost estimate, and decision payload.
- Reject malformed or partial decisions and fall back conservatively.

### 3. Implement MVP allowlisted conversation tools — P1

- lookup_customer
- create_customer
- create_property
- create_service_request
- request_callback
- transfer_call
- escalate_emergency

Requirements:

- Validate every tool argument before execution.
- Record tool calls in `call_actions`.
- Use idempotency keys.
- Require confirmation for consequential writes.
- Route external side effects through the PostgreSQL outbox.
- Make tool failures visible and retryable or escalation-triggering.

### 4. Add provider-neutral voice abstractions — P1

- Define interfaces for STT, structured reasoning, TTS, and telephony playback.
- Adapt existing Deepgram STT and OpenAI reasoning implementations.
- Prepare provider-neutral Deepgram Aura TTS and Twilio playback adapters.
- Keep SDK-specific types out of the conversation state machine.
- Normalize provider failures into typed application errors.
- Preserve provider request IDs for observability.

### 5. Expand turn and call lifecycle test coverage — P1

- Duplicate final Deepgram transcript turns
- Concurrent turn processing for one call
- Twilio stop followed by WebSocket close
- Reconnect and repeated media start events
- Malformed OpenAI JSON
- Emergency and human-request paths
- Low-confidence transcription
- Provider failure and fallback behavior
- State transition rejection
- Tool failure and retry behavior
- Idempotent call completion and stale-response prevention

### 6. Implement Twilio signature validation — P1

- Add testable Twilio signature validation.
- Validate the reconstructed public URL and POST parameters.
- Support explicit local-test configuration only.
- Reject unsigned or invalid webhook requests in deployed environments.
- Add synthetic webhook signature tests.

### 7. Capture emergency and company policy configuration — P1

- Define trade-specific emergency rules.
- Define human escalation thresholds.
- Define maximum clarification attempts.
- Define maximum call duration and silence timeout.
- Define approved emergency, callback, and fallback language.
- Define per-company recording and consent policy.
- Prevent emergency decisions that rely only on unrestricted model prompt behavior.

### 8. Improve CI and repository readiness — P2

- Run build, test, and lint in GitHub Actions.
- Add migration syntax or migration test execution when PostgreSQL is available.
- Pin and verify Node/npm versions.
- Add local setup instructions for macOS, PostgreSQL, and environment variables.
- Verify Markdown filenames and design-folder references.

### 9. Prepare spoken response playback — P2

- Implement the Deepgram Aura TTS provider adapter.
- Start with short TwiML or server-managed audio playback.
- Synthesize one short sentence or response segment at a time.
- Use a provider fallback for TTS failure.
- Defer streaming Media Stream barge-in until the state machine is stable.

### 10. Prepare local and managed PostgreSQL integration testing — P2

Deferred until the new Mac arrives and local PostgreSQL is installed.

- Create the local `ai_playground` database.
- Configure `DATABASE_URL` and `PGSSLMODE=disable`.
- Apply migrations 001–003.
- Test conversation state persistence and reload.
- Test turn and decision idempotency.
- Test call completion and provider metadata persistence.
- Test action and outbox transactions.

## GitHub issue tracking plan

The implementation backlog should be represented by one issue per item, left unassigned, with acceptance criteria and the following titles:

1. Implement the conversation state machine
2. Implement the structured AI turn decision contract
3. Implement MVP allowlisted conversation tools
4. Add provider-neutral voice provider abstractions
5. Expand turn and call lifecycle test coverage
6. Implement Twilio signature validation
7. Capture emergency and company policy configuration
8. Improve CI and repository readiness
9. Prepare spoken response playback with Deepgram Aura
10. Prepare PostgreSQL integration testing

GitHub CLI issue creation is deferred until the new MacBook Air provides a compatible and stable environment. Existing issue numbers should not be assumed until the repository has been checked after authentication.

## Deferred environment tasks

- Install local PostgreSQL on the new Mac only.
- Create and migrate the local `ai_playground` database.
- Complete Twilio account setup and purchase a test number.
- Configure a public development URL for Twilio webhooks.
- Run end-to-end Twilio, Deepgram, OpenAI, and TTS calls.
- Configure Render Beta and Production environments.
