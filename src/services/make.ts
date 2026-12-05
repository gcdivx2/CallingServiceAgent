import { createHmac, randomUUID } from 'node:crypto';
import type { VoiceEvent } from '../types/events.js';

export async function postToMake(url: string, secret: string, event: VoiceEvent): Promise<void> {
  const body = JSON.stringify({
    idempotencyKey: randomUUID(),
    event
  });
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ai-timestamp': timestamp,
      'x-ai-signature': `sha256=${signature}`
    },
    body,
    signal: AbortSignal.timeout(10_000)
  });

  if (!response.ok) {
    throw new Error(`Make webhook failed: ${response.status} ${await response.text()}`);
  }
}
