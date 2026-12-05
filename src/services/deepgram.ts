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
    // Treat 500 ms of silence as the end of what the caller said. Deepgram's default (10 ms) ended a turn at
    // every short pause, so "Yes. That's the best number." became two turns and the agent talked over the second.
    endpointing: 500,
    // Backup end of turn when background noise keeps endpointing from firing.
    utterance_end_ms: 1000,
    vad_events: true
  });
}
