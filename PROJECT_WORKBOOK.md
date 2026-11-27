# Project Workbook

This document tracks implementation progress for the Twilio → Deepgram → OpenAI → Make → GoHighLevel voice pipeline.

## Status

- **Updated:** 2026-11-27
- **Current phase:** Foundation and repository setup
- **Active implementation branch:** `feature/voice-crm-pipeline`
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
- [x] Added environment-variable example and Docker configuration.
- [x] Added an initial unit test for transcript buffering.
- [x] Created the `feature/voice-crm-pipeline` branch.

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
