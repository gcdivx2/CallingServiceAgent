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

To try a call without Twilio, keep the server running and stream spoken sentences into it (macOS only; needs the Deepgram and OpenAI keys in `.env`):

```bash
npm run fake-call -- "My kitchen sink is leaking" "I'm at 12 Oak Street"
```

It takes turns like a real caller (waits for the greeting and for each reply before the next sentence), prints each transcribed turn, the AI's decision and the final conversation state, saves a recording of both sides to a WAV file you can play with `afplay`, and shows the call's timing and estimated cost. `--file recording.wav` streams a recording instead. `--barge-in` makes the caller talk over each reply, to check that the agent stops. The Make webhook is optional; without it, turns are only stored in PostgreSQL.

`TWILIO_AUTH_TOKEN` is required, and the server won't start without it. It proves requests come from Twilio: the inbound webhook must carry a valid `X-Twilio-Signature` for `PUBLIC_BASE_URL` plus the path, and the media stream must return the per-call token the webhook issued. For local testing before you have a Twilio account, any value works, because the fake caller signs its requests with it. Use the real auth token from the Twilio console once the number is live.

When a call is escalated (a hazard such as a gas smell, or the caller asks for a person), the agent says it's connecting them, then transfers the call to `TRANSFER_PHONE` (E.164, for example `+18035550142`). Transfer needs `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` too. Without them, or if Twilio refuses the transfer, the agent takes the caller's name and number instead.

When a call ends, the server saves a summary built from the facts the caller gave. If `OWNER_EMAIL` is set, it also emails the summary to that address using [Resend](https://resend.com) (`RESEND_API_KEY`). Without the key, the email is only printed in the server log. Resend's default sender, `onboarding@resend.dev`, only delivers to the Resend account's own address. To send anywhere else, verify a domain and set `EMAIL_FROM`.

`npm test`, `npm run lint` and `npm run build` check the code. `GET /health` reports database connectivity when `DATABASE_URL` is set. On Render, set `PGSSLMODE=require` when the database requires TLS.
