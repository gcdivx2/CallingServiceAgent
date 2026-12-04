// Deepgram Aura text-to-speech, returned as raw 8 kHz mu-law so it can go straight back to Twilio.
const VOICE = 'aura-2-thalia-en';

// Repeated lines (greeting, emergency message, common questions) are synthesized once.
// shortcut: in-memory and capped at 200 lines per process, fine for one server.
const CACHE_LIMIT = 200;

export function createTts(apiKey: string) {
  const cache = new Map<string, Promise<Buffer>>();

  const synthesize = async (text: string): Promise<Buffer> => {
    const response = await fetch(
      `https://api.deepgram.com/v1/speak?model=${VOICE}&encoding=mulaw&sample_rate=8000&container=none`,
      {
        method: 'POST',
        headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      }
    );
    if (!response.ok) {
      throw new Error(`Deepgram TTS failed: ${response.status} ${await response.text()}`);
    }
    return Buffer.from(await response.arrayBuffer());
  };

  const tts = (text: string): Promise<Buffer> => {
    let audio = cache.get(text);
    if (!audio) {
      audio = synthesize(text);
      audio.catch(() => cache.delete(text)); // retry next time instead of caching a failure
      if (cache.size < CACHE_LIMIT) cache.set(text, audio);
    }
    return audio;
  };
  // Lets callers count only the characters that are actually billed.
  return Object.assign(tts, { isCached: (text: string) => cache.has(text) });
}
