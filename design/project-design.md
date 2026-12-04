# Product and System Design

## 1. Product goal

Replace after-hours answering services for small and medium home-service businesses, including plumbing, roofing, HVAC, electrical, and handyman companies.

The service must answer calls, identify the service need, capture the caller and property, determine urgency, notify the appropriate people, schedule or propose appointments, and preserve an auditable record.

## 2. Architectural principles

- Twilio is the telephony ingress; PostgreSQL is the system of record.
- Deepgram and OpenAI provide real-time assistance, not the source of truth.
- External integrations run through durable, retryable outbox events.
- State changes use explicit statuses and append-only action history.
- Every tenant-owned record belongs to a company.
- Customer data, transcripts, and recordings require retention and access controls.
- The initial implementation may be single-company, but the schema and APIs must remain multi-tenant ready.

## 3. Core domains

### Companies

A company represents one home-service business. It owns phone numbers, customers, calls, technicians, service requests, and appointments.

Company configuration should include time zone, service types, business hours, after-hours rules, emergency policy, AI instructions, notification recipients, and tenant status.

### Phone-number routing

A Twilio phone number maps directly to a company and optionally to an inbound route. It must not be inferred from phone-number text alone.

### Customers and properties

Customers represent people or businesses. Properties represent places where work occurs.

One customer may have multiple properties, and property-level notes can include access instructions, utility locations, pets, hazards, or special instructions.

### Calls

Every Twilio call gets a database row immediately after start events are received. Calls retain Twilio identifiers, caller identity, route, timestamps, status, outcome, summary, and recording/consent state.

### Transcript turns and extracted facts

Transcript turns preserve the chronological conversation and confidence. Extracted call events preserve structured findings such as service type, emergency status, callback request, and requested appointment window.

Both records are append-only. A call summary may be regenerated or revised without deleting the evidence that produced it.

### Service requests

A service request is work identified during or after a call. It belongs to a company, customer, property, and optionally a call.

The initial workflow is:

```text
new -> needs_review -> contacting_technician -> technician_assigned
    -> appointment_scheduled -> in_progress -> completed
```

Terminal states include cancelled and unable_to_reach.

### Technicians

Technicians belong to a company and have skills, service areas, contact channels, active status, and availability records.

Availability is a separate time-based record rather than only a field on the technician.

### Dispatches

Dispatches track attempts to contact technicians through SMS, voice, email, or another integration. A technician may accept or decline a request and dispatch attempts may expire or fail.

Dispatch history is kept separately from the resulting technician assignment.

### Appointments

Appointments track proposed and confirmed work windows, timezone, assigned technician, confirmation status, notes, and lifecycle.

The initial status workflow is:

```text
proposed -> confirmed -> technician_confirmed -> in_progress
         -> completed
```

Rescheduled and cancelled are terminal or reversible states as appropriate.

### Call actions

Call actions are append-only records for consequential operations such as creating a service request, dispatching a technician, proposing an appointment, sending SMS, or notifying the office.

Actions must retain status, payload, result, initiator, timestamps, and errors.

### Outbox

External work uses a PostgreSQL outbox table. The voice service may create an action and outbox event transactionally, while a worker retries delivery independently.

Example event types:

- `call.completed`
- `service_request.created`
- `technician.dispatch_requested`
- `appointment.confirmation_requested`
- `customer.sms_requested`
- `crm.sync_requested`

## 4. Data isolation and security

- Every tenant-owned table includes `company_id`.
- Application queries filter on company ID as well as resource ID.
- Twilio phone numbers map to a company and validate that route before processing calls.
- API credentials and provider secrets belong outside SQL and remain environment-scoped.
- Administrative and service credentials use least-privilege database roles.
- Background jobs require both company and resource identifiers.
- Sensitive fields are redacted from logs.

## 5. Reliability

- Calls and transcripts are inserted promptly and independently from third-party delivery.
- External calls use bounded retries and exponential backoff.
- Duplicate Twilio events and webhook deliveries use idempotency keys.
- Outbox events remain queued until successfully delivered or explicitly failed.
- The worker records claim time and lock ownership to prevent duplicate processing.
- Conversation state is snapshotted to PostgreSQL each turn, so a call can resume after a restart. Drain live WebSocket calls before a redeploy.

## 6. Emergency and human-escalation policy

The AI must not make medical or emergency-service guarantees. The system should identify credible emergency indicators and follow the company's explicit policy.

Examples requiring human review or explicit escalation may include:

- Gas smell or suspected carbon monoxide
- Active electrical hazard or fire
- Flooding that threatens occupants or property
- Structural collapse or imminent roof failure
- A caller unable to describe the location or in immediate danger

The company must configure whether emergency calls are transferred, escalated to an on-call owner, or handled by a callback-only workflow.

## 7. Operational dashboard

The first dashboard should support:

- Live and recent calls
- Call transcripts and structured findings
- Calls requiring human review
- Service requests and priorities
- Dispatch status and technician responses
- Today's and upcoming appointments
- Missed callbacks
- Failed integrations and retry state

The dashboard should expose operational outcomes, not raw model diagnostics.

## 8. Build plan: vertical slices

Build in thin end-to-end slices, not layers. Each slice ends with something that can be demoed or put in front of a real shop. Sized for a side project at about 6-8 hours a week.

The product is the front-office layer: it answers, captures, escalates and notifies. The shop's own CRM or calendar (Jobber, Housecall Pro, Google Calendar) owns jobs, technicians and appointments. PostgreSQL stays the system of record for calls, transcripts and actions. The owner's main interface is SMS and email, not a dashboard.

### Slice 1: first call (about 4-6 weeks)

1. Setup: Twilio number, PostgreSQL, secrets, a tunnel for local dev, Twilio signature validation, and a Twilio fallback URL that forwards to the owner's phone. Submit A2P 10DLC registration now, since it takes days to weeks.
2. Stream connects: accept the Media Streams WebSocket, log start and stop, insert a call row on start, handle close.
3. Hearing: pipe audio to Deepgram, store final transcripts as turns, tune endpointing.
4. Speaking: synthesize a fixed greeting with Deepgram Aura (8 kHz mu-law), send it back over the same WebSocket, and use mark events to know what was actually heard.
5. One AI turn: structured decision with the spoken text first, validated, driving the state machine. Use a small, fast model.
6. Fact capture: persist extracted facts and generate the end-of-call summary. Take the caller's number from Twilio caller ID and confirm it.
7. Owner notification: an outbox worker sends the summary (email until 10DLC is approved).
8. Escalation basics: transfer when the caller asks for a person, plus a keyword hazard check that escalates immediately from any state.
9. Metrics: STT, LLM and TTS latency per turn, and tokens and provider cost per call.

Done when 10 test calls run end to end, every call produces an accurate summary, emergencies always escalate, and the first response lands in under about 2.5 seconds.

Test calls to run after step 9: a clear booking request; an unclear name and address that must be confirmed; an interruption mid-sentence; long silence then hang-up; asking for a human; gas smell in the first sentence; a service the shop doesn't offer; background noise; a spam or silent call; killing the server mid-call to check the fallback.

### Slice 2: safe

Emergency rules (keyword check plus LLM) that preempt from any state, escalation to the on-call person by SMS or call, fallbacks, per-turn state snapshots, and per-company hours, services, service area and emergency contacts.

Done when a scripted set of emergency calls always escalates correctly.

### Slice 3: recover leads

Missed-call text-back, after-hours vs business-hours rules, customer and property lookup or create, and a daily recap message to the owner.

Done when a pilot shop sees recovered leads in its recap.

### Slice 4: book

Google Calendar free/busy, appointment proposals, customer confirmation by SMS, then one CRM sync (Jobber or Housecall Pro).

Done when a caller can book a slot with no human involved.

### Slice 5: run it as a business

Self-serve onboarding, a thin dashboard (call list, transcript, failed syncs), usage and cost metrics, billing, retention and deletion controls, row-level security, and number provisioning.

### Schema direction

- Defer technicians, technician availability and dispatches. Use notification recipients (name, phone, role, on-call schedule) instead, and model dispatch as notify call actions with a response status until a customer has multiple techs.
- Reduce service requests to `new`, `needs_review`, `synced`, `closed`. The CRM owns the rest.
- Reduce appointments to `proposed`, `confirmed`, `cancelled`, with an external ID for the calendar or CRM record.
- Add when needed: company settings (hours, emergency policy), integration connections (references to tenant credentials) and usage events (cost tracking and billing).

The tables in `migrations/001_initial.sql` still follow the earlier phase plan. No code uses the deferred ones yet; trim them in a new migration rather than editing applied ones.

## 9. Initial design decisions

- PostgreSQL is the initial system of record.
- Render PostgreSQL is the initial managed database target.
- Plain SQL migrations provide the first implementation phase without adding an ORM.
- The first database scope is schema foundation and call persistence, not the complete operator dashboard.
- AI output is advisory until persisted and validated.
- External side effects are delivered through the outbox, not direct synchronous writes.
- Custom voice stack (Twilio, Deepgram, OpenAI) over a hosted voice platform, for control and a consistent caller experience. Keep STT, TTS, LLM and telephony behind interfaces.
- Persist small conversation state snapshots per turn so a call can recover after a restart.
