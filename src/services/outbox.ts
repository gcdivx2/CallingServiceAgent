import type { Pool } from 'pg';

export type Email = { to: string; subject: string; text: string };
export type SendEmail = (email: Email, idempotencyKey: string) => Promise<void>;

const MAX_ATTEMPTS = 5;
// A row left in 'processing' this long belongs to a worker that died mid-send; pick it up again.
const STUCK_AFTER = "interval '5 minutes'";

// Saves the summary on the call and queues the owner email in one transaction, so a crash can't do only half.
export async function finishCall(
  database: Pool,
  callSid: string,
  summary: { subject: string; text: string },
  ownerEmail: string | undefined
) {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      UPDATE calls
      SET status = 'completed', ended_at = COALESCE(ended_at, now()),
          summary = COALESCE($2, summary), updated_at = now()
      WHERE twilio_call_sid = $1
    `, [callSid, summary.text]);
    if (ownerEmail) {
      await client.query(`
        INSERT INTO outbox_events (event_type, payload, idempotency_key)
        VALUES ('owner_summary_email', $1, $2)
        ON CONFLICT (idempotency_key) WHERE company_id IS NULL DO NOTHING
      `, [{ to: ownerEmail, ...summary, callSid }, `owner-summary:${callSid}`]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// Claims one due event (SKIP LOCKED, so several servers never take the same one) and delivers it.
// Returns false when there was nothing to do.
export async function processNextOutboxEvent(database: Pool, sendEmail: SendEmail, workerId: string): Promise<boolean> {
  const claimed = await database.query<{ id: string; event_type: string; payload: Email; attempts: number; idempotency_key: string }>(`
    UPDATE outbox_events
    SET status = 'processing', locked_at = now(), locked_by = $1, attempts = attempts + 1
    WHERE id = (
      SELECT id FROM outbox_events
      WHERE (status = 'pending' AND available_at <= now())
         OR (status = 'processing' AND locked_at < now() - ${STUCK_AFTER})
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, event_type, payload, attempts, idempotency_key
  `, [workerId]);
  const event = claimed.rows[0];
  if (!event) return false;

  try {
    if (event.event_type !== 'owner_summary_email') throw new Error(`Unknown outbox event type: ${event.event_type}`);
    await sendEmail(event.payload, event.idempotency_key);
    await database.query(`
      UPDATE outbox_events SET status = 'completed', processed_at = now(), locked_at = NULL, last_error = NULL WHERE id = $1
    `, [event.id]);
  } catch (error) {
    const giveUp = event.attempts >= MAX_ATTEMPTS;
    console.error(`Outbox event ${event.id} failed (attempt ${event.attempts}${giveUp ? ', giving up' : ''})`, error);
    // Retry after 1, 4, 9, 16 minutes.
    await database.query(`
      UPDATE outbox_events
      SET status = $2, last_error = $3, locked_at = NULL,
          available_at = now() + make_interval(mins => $4)
      WHERE id = $1
    `, [event.id, giveUp ? 'failed' : 'pending', String(error), event.attempts ** 2]);
  }
  return true;
}

// shortcut: polls every few seconds from each server process; switch to LISTEN/NOTIFY if the delay or load matters.
export function startOutboxWorker(database: Pool, sendEmail: SendEmail, workerId: string, intervalMs = 5000) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      while (await processNextOutboxEvent(database, sendEmail, workerId)) { /* drain everything that is due */ }
    } catch (error) {
      console.error('Outbox worker failed', error);
    } finally {
      running = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}

// Resend's HTTP API. Without an API key the email is only logged, so local fake calls work without an account.
export function createEmailSender(resendApiKey: string | undefined, from: string): SendEmail {
  return async (email, idempotencyKey) => {
    if (!resendApiKey) {
      console.log(`Email not sent (RESEND_API_KEY is not set). To: ${email.to}\nSubject: ${email.subject}\n${email.text}`);
      return;
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey // a retry after a lost response doesn't send a second email
      },
      body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text }),
      signal: AbortSignal.timeout(10_000) // a hung request would stall the worker for every queued email
    });
    if (!response.ok) throw new Error(`Resend failed: ${response.status} ${await response.text()}`);
  };
}
