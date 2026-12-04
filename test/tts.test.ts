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

  it('hands over audio as it streams, then the whole cached line at once', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      }
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
    const tts = createTts('key');

    const streamed: number[][] = [];
    expect([...await tts('Hello', chunk => streamed.push([...chunk]))]).toEqual([1, 2, 3]);
    expect(streamed).toEqual([[1, 2], [3]]);

    const again: number[][] = [];
    await tts('Hello', chunk => again.push([...chunk]));
    expect(again).toEqual([[1, 2, 3]]);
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
