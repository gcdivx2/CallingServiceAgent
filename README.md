# CallingServiceAgent

An AI phone agent for small home-service businesses (plumbers, HVAC, electricians, cleaners, landscapers). It answers calls, captures the job details, escalates emergencies, and tells the owner what happened.

Built on a custom stack for control over the caller experience: Twilio Media Streams → Deepgram Nova-2 → OpenAI structured decisions → PostgreSQL. Events currently go to a Make webhook; owner notifications and CRM sync (Jobber or Housecall Pro) come in later slices.

Code moved here from `gcdivx2/ai-playground` with its git history.

## Where things are

- `src/index.ts`: HTTP server and the Twilio Media Streams WebSocket loop
- `src/routes/twilio.ts`: inbound voice webhook (TwiML)
- `src/services/`: Deepgram, OpenAI decisions, conversation state machine, call capture, Make webhook, database pool
- `migrations/`: plain SQL migrations, applied by `scripts/migrate.mjs`
- `design/`: product design, architecture, requirements, and the workbook that tracks progress

The build plan is in `design/project-design.md` section 8 (slices), and current status is in `design/workbook.md`.

## Run it

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
npm run db:migrate
```

```bash
npm run dev
```

`npm test`, `npm run lint` and `npm run build` check the code. `GET /health` reports database connectivity when `DATABASE_URL` is set. On Render, set `PGSSLMODE=require` when the database requires TLS.
