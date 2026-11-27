import { createClient } from '@deepgram/sdk';

export function createDeepgram(apiKey: string) {
  const deepgram = createClient(apiKey);

  return deepgram.listen.live({
    model: 'nova-2',
    language: 'en-US',
    encoding: 'mulaw',
    sample_rate: 8000,
    channels: 1,
    punctuate: true,
    interim_results: true,
    smart_format: true,
    utterance_end_ms: 1000,
    vad_events: true
  });
}
