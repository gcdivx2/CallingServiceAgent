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
- Active call state remains in memory only; durable call facts are written to PostgreSQL.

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

## 8. Implementation phases

### Phase 1: durable call records

- Company and phone-number routing
- Customers and properties
- Calls and transcript turns
- Call actions and extracted events
- Database health readiness

### Phase 2: work and dispatch

- Technicians and availability
- Service requests
- Dispatch attempts
- SMS, call, and CRM integrations
- Outbox worker

### Phase 3: scheduling

- Appointment proposals and confirmations
- Calendar integration
- Technician confirmation
- Rescheduling and cancellation
- Customer reminders

### Phase 4: operations

- Company dashboard
- Reporting and billing metrics
- Consent and retention controls
- Row-level security and stricter database roles
- Multi-company administration

## 9. Initial design decisions

- PostgreSQL is the initial system of record.
- Render PostgreSQL is the initial managed database target.
- Plain SQL migrations provide the first implementation phase without adding an ORM.
- The first database scope is schema foundation and call persistence, not the complete operator dashboard.
- AI output is advisory until persisted and validated.
- External side effects are delivered through the outbox, not direct synchronous writes.
