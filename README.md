# ai-playground

Node.js voice pipeline for Twilio → Deepgram → OpenAI → Make → GoHighLevel.

## Architecture

- **Ingress:** Twilio Media Streams forwards G.711 μ-law WebSocket frames.
- **Transcription:** frames are relayed as raw 8 kHz μ-law bytes to Deepgram Nova-2.
- **Reasoning:** finalized transcript turns are sent to OpenAI for structured extraction.
- **Orchestration:** an event is signed and posted to a Make webhook.
- **CRM:** Make performs the REST mutation in GoHighLevel.

## Layout

```text
src/
  config.ts
  index.ts
  routes/twilio.ts
  services/deepgram.ts
  services/openai.ts
  services/make.ts
  services/transcript-buffer.ts
  types/events.ts
test/
  transcript-buffer.test.ts
  payload.test.ts
.env.example
Dockerfile
package.json
```
