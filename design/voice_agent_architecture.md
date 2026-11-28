# Voice Agent Architecture

## Selected MVP architecture

```text
Caller
  -> Twilio phone number
  -> Twilio Media Streams
  -> Deepgram Nova speech-to-text
  -> Node.js conversation orchestrator
  -> PostgreSQL call state and audit records
  -> OpenAI structured decision engine
  -> Deepgram Aura text-to-speech
  -> Twilio spoken response playback
  -> PostgreSQL outbox
  -> CRM, SMS, calendar, and technician integrations
```

## Service responsibilities

### Twilio

- Owns the telephone call, caller and destination identifiers, call lifecycle, DTMF where needed, transfers, and Media Streams transport.
- Terminates the call and sends the stream to the application.
- Requires signature validation for inbound webhook requests.
- Plays synthesized audio and performs human transfer.

### Deepgram Nova

- Converts 8 kHz G.711 mu-law audio to streaming text.
- Provides final and interim transcripts and confidence data.
- Receives only application audio, not caller identity or business records.

### Node.js orchestrator

- Maintains exactly one response turn in flight per call.
- Receives final Deepgram turns and a duplicate-safe sequence number.
- Loads conversation state and company policy from PostgreSQL.
- Sends bounded call context to OpenAI.
- Validates every structured decision and tool request.
- Executes only allowlisted application tools.
- Persists facts, transcript turns, decisions, actions, and failures.
- Coordinates TTS, playback, barge-in, timeout, and human escalation.

### PostgreSQL

- Is the system of record for call facts and conversation state.
- Stores tenant, call, turn, extraction, action, outcome, metric, and correction records.
- Prevents lost call state during provider or application restarts.
- Provides durable outbox records for external integrations.
- Must not receive raw audio in the initial implementation.

### OpenAI

- Produces structured JSON decisions, not autonomous side effects.
- Receives only the approved conversation context and company policy.
- Extracts caller facts, urgency, intent, required next fields, next question, and suggested action.
- Must return a schema-valid response.
- Does not infer technician availability or dispatch a technician directly.

### Deepgram Aura

- Converts short, approved agent responses into telephony-compatible speech.
- Receives text only after the state machine and tool validation permit a response.
- Synthesizes one sentence or a short response segment at a time.
- Is replaceable by ElevenLabs or another TTS provider through a provider interface.

### Outbox worker

- Persists external side effects transactionally with call actions.
- Processes CRM, SMS, calendar, technician, Make, and notification operations.
- Implements bounded retries, idempotency, dead-letter handling, and replay.

## Initial conversation state machine

```text
greeted
  -> identify_service
  -> identify_location
  -> collect_caller_details
  -> assess_urgency
  -> offer_next_step
  -> confirm_action
  -> completed_or_escalated
```

The state machine is deterministic. OpenAI may suggest the next state and extracted facts, but application code validates allowed transitions.

## MVP collected facts

- Caller name
- Caller phone
- Customer or property address
- Property access notes where relevant
- Service category
- Problem description
- Urgency
- Callback preference
- Appointment preference
- Human assistance request

## Agent decision contract

Every OpenAI turn should return:

- `intent`
- `urgency`
- `nextQuestion`
- `extractedFacts`
- `missingRequiredFields`
- `suggestedAction`
- `requiresHuman`
- `confidence`
- `promptVersion`

An additional tool-result field is needed after application tools execute:

- `toolStatus`
- `toolResult`
- `toolError`

## Allowlisted MVP tools

- `lookup_customer`
- `create_customer`
- `create_property`
- `create_service_request`
- `request_callback`
- `transfer_call`
- `escalate_emergency`

Later tools:

- `check_availability`
- `offer_appointment`
- `confirm_appointment`
- `dispatch_technician`
- `reschedule_appointment`
- `cancel_appointment`

Tool calls are application methods with server-side validation. The model cannot directly call a database or arbitrary URL.

## Emergency policy

Emergency facts are classified conservatively. Confirmed or credible active hazards require a company-configured escalation path before normal service capture continues.

Examples include:

- Active fire or collapse
- Suspected gas leak or carbon monoxide
- Live electrical hazard
- Major flooding or structural danger
- Any situation requiring immediate emergency services

The agent must not provide medical or emergency-service guarantees. It may direct the caller to local emergency services under the company's approved policy and then request human escalation.

## Spoken response strategy

The MVP starts with server-managed TwiML/Say or short audio playback rather than streaming media playback.

- OpenAI produces short text, ideally one or two sentences.
- Deepgram Aura synthesizes text in short segments.
- Twilio plays approved audio.
- State advances only after successful synthesis/playback scheduling.
- Barge-in support is added after the fallback conversation is stable.

## Latency targets

- End-of-turn silence: 300–600 ms
- Deepgram finalization: 100–300 ms
- PostgreSQL load/update: 20–100 ms
- OpenAI structured decision: 300–900 ms
- Aura first audio: 150–500 ms
- Target initial spoken response: approximately 1.5–2.5 seconds

## Recovery behavior

- Duplicate Deepgram final turns are ignored.
- One turn processing task may be active per call.
- State is reloaded from PostgreSQL after provider or process restart.
- Deepgram failures terminate or route the call to a human fallback.
- OpenAI malformed output triggers conservative clarification or human transfer, not invented facts.
- TTS failure retries once, then uses a fallback provider or TwiML speech.
- Twilio stop and WebSocket close both complete call capture.
- External side effects are retried from the outbox.

## Human fallback

The agent must transfer or request a callback when:

- The caller explicitly requests a person.
- Emergency escalation applies.
- Required facts remain uncertain after bounded retries.
- Transcription quality is too low to proceed safely.
- OpenAI or a required tool repeatedly fails.
- Caller intent is outside configured service categories.
- The caller expresses a sensitive, disputed, or high-risk situation.

## Privacy and consent

- Recording remains disabled until consent, legal review, and customer configuration are complete.
- Transcript and recording retention are configurable per company.
- Secrets and transcripts are absent from application logs.
- Twilio call IDs and Deepgram/OpenAI provider IDs may be stored for traceability.
- Call data must be scoped by company and protected by role-based access.
- Customer deletion and transcript redaction workflows are required before production.
