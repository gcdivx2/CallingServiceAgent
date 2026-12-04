import { describe, expect, it, vi } from 'vitest';
import { processNextOutboxEvent } from '../src/services/outbox.js';

const email = { to: 'owner@example.com', subject: 'New call', text: 'Details' };

// A fake pool: the first query claims the given event, later queries record how it was settled.
function fakeDatabase(event?: { attempts: number }) {
  const updates: { sql: string; params: unknown[] }[] = [];
  let claimed = false;
  return {
    updates,
    query: async (sql: string, params: unknown[]) => {
      if (!claimed) {
        claimed = true;
        return { rows: event ? [{ id: 'e1', event_type: 'owner_summary_email', payload: email, idempotency_key: 'owner-summary:CA1', ...event }] : [] };
      }
      updates.push({ sql, params });
      return { rows: [] };
    }
  };
}

describe('processNextOutboxEvent', () => {
  it('returns false when nothing is due', async () => {
    expect(await processNextOutboxEvent(fakeDatabase() as never, vi.fn(), 'w')).toBe(false);
  });

  it('sends the email with its idempotency key and marks the event completed', async () => {
    const database = fakeDatabase({ attempts: 1 });
    const send = vi.fn(async () => undefined);
    expect(await processNextOutboxEvent(database as never, send, 'w')).toBe(true);
    expect(send).toHaveBeenCalledWith(email, 'owner-summary:CA1');
    expect(database.updates[0].sql).toContain("status = 'completed'");
  });

  it('retries a failed send later, and gives up after the last attempt', async () => {
    const failing = vi.fn(async () => { throw new Error('down'); });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const retried = fakeDatabase({ attempts: 2 });
    await processNextOutboxEvent(retried as never, failing, 'w');
    expect(retried.updates[0].params).toEqual(['e1', 'pending', 'Error: down', 4]);

    const abandoned = fakeDatabase({ attempts: 5 });
    await processNextOutboxEvent(abandoned as never, failing, 'w');
    expect(abandoned.updates[0].params[1]).toBe('failed');
  });
});
