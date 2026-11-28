# ai-playground

Node.js voice pipeline for Twilio → Deepgram → OpenAI → Make → GoHighLevel.

## Architecture

- **Ingress:** Twilio Media Streams forwards G.711 μ-law WebSocket frames.
- **Transcription:** frames are relayed as raw 8 kHz μ-law bytes to Deepgram Nova-2.
- **Reasoning:** finalized transcript turns are sent to OpenAI for structured extraction.
- **Orchestration:** an event is signed and posted to a Make webhook.
- **CRM:** Make performs the REST mutation in GoHighLevel.

## Layout

```text
src/
  config.ts
  index.ts
  routes/twilio.ts
  services/deepgram.ts
  services/openai.ts
  services/make.ts
  services/database.ts
  services/transcript-buffer.ts
  types/events.ts
migrations/
  001_initial.sql
scripts/
  migrate.mjs
design/
  project-design.md
  voice_agent_architecture.md
  voice_agent_requirements.md
  workbook.md
test/
  transcript-buffer.test.ts
.env.example
package.json
```

## PostgreSQL setup

Set `DATABASE_URL` to the managed PostgreSQL connection string. On Render, set `PGSSLMODE=require` when the database requires TLS.

Apply migrations:

```bash
npm run db:migrate
```

The migration runner tracks applied files in `schema_migrations` and rolls back failed migrations atomically.

The `/health` endpoint reports database connectivity when `DATABASE_URL` is configured:

```text
GET /health
```

See `design/project-design.md` for domain models, tenant isolation, dispatch workflows, appointments, reliability, and security considerations.
