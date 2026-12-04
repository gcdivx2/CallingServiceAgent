import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTts } from '../src/services/tts.js';

afterEach(() => vi.unstubAllGlobals());

describe('createTts', () => {
  it('synthesizes a repeated line only once', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal('fetch', fetchMock);
    const tts = createTts('key');

    expect([...await tts('Hello')]).toEqual([1, 2, 3]);
    expect([...await tts('Hello')]).toEqual([1, 2, 3]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a line whose synthesis failed', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9])));
    vi.stubGlobal('fetch', fetchMock);
    const tts = createTts('key');

    await expect(tts('Hello')).rejects.toThrow('Deepgram TTS failed: 503');
    expect([...await tts('Hello')]).toEqual([9]);
  });
});
