# CallingServiceAgent

AI phone agent for small home-service businesses. Custom stack: Twilio Media Streams → Deepgram → OpenAI → PostgreSQL (Node, TypeScript, plain SQL migrations).

- Build plan: `design/project-design.md` section 8 (vertical slices). Status and known issues: `design/workbook.md`. Update the workbook when a slice step lands.
- Safety first: emergencies must escalate from any state, and AI output is advisory until validated. Never let a model decision silently drop a call event.
- Checks: `npm test`, `npm run lint`, `npm run build`.
