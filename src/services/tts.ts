// Deepgram Aura text-to-speech, returned as raw 8 kHz mu-law so it can go straight back to Twilio.
const VOICE = 'aura-2-thalia-en';

// Repeated lines (greeting, emergency message, common questions) are synthesized once.
// shortcut: in-memory and capped at 200 lines per process, fine for one server.
const CACHE_LIMIT = 200;

export function createTts(apiKey: string) {
  const cache = new Map<string, Promise<Buffer>>();

  // onAudio gets each chunk as Deepgram streams it, so playback can start before the whole line exists.
  const synthesize = async (text: string, onAudio?: (chunk: Buffer) => void): Promise<Buffer> => {
    const response = await fetch(
      `https://api.deepgram.com/v1/speak?model=${VOICE}&encoding=mulaw&sample_rate=8000&container=none`,
      {
        method: 'POST',
        headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        // Covers the streamed body too: a hung request would block every later line, the emergency message included.
        signal: AbortSignal.timeout(10_000)
      }
    );
    if (!response.ok) {
      throw new Error(`Deepgram TTS failed: ${response.status} ${await response.text()}`);
    }
    const chunks: Buffer[] = [];
    for await (const chunk of response.body ?? []) {
      chunks.push(Buffer.from(chunk));
      onAudio?.(chunks.at(-1)!);
    }
    return Buffer.concat(chunks);
  };

  const tts = async (text: string, onAudio?: (chunk: Buffer) => void): Promise<Buffer> => {
    const cached = cache.get(text);
    if (cached) {
      const audio = await cached;
      onAudio?.(audio);
      return audio;
    }
    const audio = synthesize(text, onAudio);
    audio.catch(() => cache.delete(text)); // retry next time instead of caching a failure
    if (cache.size < CACHE_LIMIT) cache.set(text, audio);
    return audio;
  };
  // Lets callers count only the characters that are actually billed.
  return Object.assign(tts, { isCached: (text: string) => cache.has(text) });
}
