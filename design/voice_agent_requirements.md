# Voice Agent MVP Requirements

## Purpose

Build a production-minded after-hours call assistant for plumbing, roofing, HVAC, electrical, and handyman businesses.

The MVP must answer inbound calls, identify the service need, capture the caller and service location, assess urgency, follow the company's policy, create a durable service request or callback, and escalate to a human when appropriate.

## Functional requirements

### FR-1: Inbound call setup

- Receive and validate Twilio inbound voice webhooks.
- Resolve the receiving phone number to exactly one company.
- Create or update a call record before serving TwiML.
- Connect the call to a WebSocket Media Stream.
- Store Call SID, Stream SID, caller number, destination number, timestamps, and initial status.

### FR-2: Real-time transcription

- Stream G.711 mu-law audio at 8 kHz to Deepgram Nova.
- Process only final, speech-complete transcript turns for conversation decisions.
- Preserve interim results for quality diagnostics without treating them as caller turns.
- Store final turns in sequence order with confidence and provider request metadata.
- Ignore duplicate or stale transcript results.

### FR-3: Conversation state

- Persist a conversation state for every active call.
- Track current state, extracted facts, missing fields, last agent question, and turn count.
- Permit only documented state transitions.
- Reload state from PostgreSQL after application restart or provider reconnect.
- Prevent concurrent response processing for the same call.

### FR-4: Greeting and information collection

The MVP must collect or determine:

- Caller name
- Callback number
- Service address or property identifier
- Trade and service category
- Problem description
- Urgency
- Callback or appointment preference
- Whether the caller requests a person

The agent must ask bounded, non-leading questions and avoid inventing facts.

### FR-5: Structured AI decisions

- Send the latest user turn and approved conversation context to OpenAI.
- Request JSON Schema-constrained structured output.
- Record model, prompt version, latency, token usage, and cost estimate.
- Reject malformed output and incomplete decisions.
- Validate `requiresHuman`, urgency, and suggested action with application code.

### FR-6: Spoken responses

- Use Deepgram Aura for initial TTS playback.
- Limit responses to short, naturally spoken sentences.
- Schedule playback only after state and tool validation succeeds.
- Support provider fallback when TTS fails.
- Preserve a provider-neutral TTS interface.

### FR-7: Human escalation

The agent must offer or execute human escalation for:

- A caller explicitly requesting a person
- Credible emergency indicators
- Sensitive or high-risk situations
- Repeated uncertain responses
- Repeated low-confidence transcription
- Required provider or tool failures
- Unsupported service categories

Emergency transfer and local emergency guidance follow company policy and cannot be inferred only from a general prompt.

### FR-8: Service request creation

- Create a customer and property when confirmed by the caller.
- Create a service request linked to the call.
- Preserve call, customer, property, service, description, urgency, and status.
- Record all consequential changes as call actions.
- Never create a customer, property, or service request for unconfirmed or low-confidence information.

### FR-9: Callback requests

- Accept callback request as an MVP action.
- Store callback number and preferred time window.
- Create a durable outbox event for notification delivery.
- Display pending callback requests in operations tools.

### FR-10: Call completion

- Mark the call complete on Twilio stop or WebSocket close.
- Store summary, outcome, end time, and any completed action.
- Store call metrics for duration and response latency.
- Ensure stop and close events are idempotent.

### FR-11: Durable external actions

- External CRM, SMS, email, calendar, and dispatch operations use PostgreSQL outbox events.
- Record an idempotency key for each action.
- Bounded retries, exponential backoff, and dead-letter status are required.
- No external side effect is created without an action record.

## Non-functional requirements

### NFR-1: Latency

- Target 300–600 ms end-of-turn pause.
- Target approximately 1.5–2.5 seconds until the first spoken response.
- Instrument provider, database, and turn latencies.
- Interrupt stale work if the caller barges in or the call ends.

### NFR-2: Reliability

- One turn processor may run per call.
- Duplicate Twilio and Deepgram events are idempotent.
- Call state survives application restart and provider reconnect.
- Database writes fail safe and do not silently invent completed actions.
- External provider failures retry with bounded limits.

### NFR-3: Security

- Validate Twilio request signatures.
- Resolve phone numbers to authorized companies.
- Apply company ownership filters to every database query.
- Store provider secrets outside source control.
- Redact secrets and sensitive transcript content from logs.
- Use least-privilege database credentials.

### NFR-4: Privacy and consent

- Recording is disabled until consent and retention policy are implemented and reviewed.
- Each company must configure retention periods.
- Transcripts require role-based access.
- Support customer deletion and transcript redaction workflows.
- Store a recording object key or URL, not recording audio in PostgreSQL.

### NFR-5: Observability

- Emit structured logs by Call SID and provider request ID.
- Track call count, abandoned calls, turn count, average latency, provider failures, and human escalation count.
- Store enough metadata to compare prompt and model versions.
- Never log Twilio auth secrets or customer secrets.

### NFR-6: Operational limits

- Configurable maximum call duration.
- Configurable maximum turns.
- Configurable silence timeout and maximum unanswered clarification attempts.
- Graceful cleanup of stale Deepgram and WebSocket sessions.

## MVP data requirements

The database must retain:

- Company and phone-number routing
- Call lifecycle and identifiers
- Transcript turns and confidence
- Conversation state and extracted facts
- AI model, prompt, latency, and token metadata
- Human corrections and call outcomes
- Service requests and callback requests
- Call actions and outbox events
- Provider and recording references
- Call metrics

## Provider abstraction requirements

Create provider-neutral interfaces for:

- STT
- TTS
- Structured reasoning
- Telephony playback
- SMS or voice notification
- CRM synchronization

Provider implementations must not leak SDK-specific types into the conversation state machine.

## Acceptance criteria

### AC-1: Basic call

- A test caller reaches the inbound route.
- One call, one stream, and one conversation state are created.
- The caller may provide a plumbing or HVAC problem.
- Final speech is stored as ordered transcript turns.
- OpenAI returns schema-valid extraction.
- The agent asks only for missing facts.
- A service request or callback is created only after validation.

### AC-2: Repeat stop event

- Twilio stop and WebSocket close produce the same completed-call state.
- No duplicate turn, extraction, action, or outbox event is created.

### AC-3: Human request

- A caller asking for a person sets `requiresHuman` and triggers the company fallback path.
- A human transfer or callback request is persisted.

### AC-4: Emergency

- A credible emergency enters the company emergency state.
- Normal appointment or service collection does not continue first.
- Emergency escalation is audited.

### AC-5: Provider failure

- OpenAI malformed output causes conservative clarification or human fallback.
- TTS failure uses fallback synthesis or TwiML behavior.
- Database failure is visible and never reported as successful action completion.
- Outbox delivery failure remains retryable.

### AC-6: Quality review

- A reviewer can inspect call transcript, extracted facts, model/prompt version, outcome, and correction history.
- Reviewer corrections do not overwrite original extraction records.

## Explicitly out of MVP scope

- Real-time barge-in across continuous Media Stream audio
- Technician availability and dispatch automation
- Appointment scheduling and calendar integration
- Autonomous dispatch decisions
- Agentic arbitrary database or CRM actions
- Recording or transcription without customer/legal approval
- Full operational dashboard
- Automated billing or customer pricing
- Autonomous emergency authority or medical advice
