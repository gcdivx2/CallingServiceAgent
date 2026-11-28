import OpenAI from 'openai';

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    intent: { type: 'string' },
    customerName: { type: ['string', 'null'] },
    customerEmail: { type: ['string', 'null'] },
    customerPhone: { type: ['string', 'null'] },
    summary: { type: 'string' },
    requestedAction: { type: 'string' },
    urgency: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
    requiresHuman: { type: 'boolean' }
  },
  required: ['intent', 'customerName', 'customerEmail', 'customerPhone', 'summary', 'requestedAction', 'urgency', 'requiresHuman']
} as const;

export type ExtractionResult = {
  payload: Record<string, unknown>;
  model: string;
  promptVersion: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
};

export function createOpenAI(apiKey: string, model: string) {
  const client = new OpenAI({ apiKey });

  return async (transcript: string): Promise<ExtractionResult> => {
    const startedAt = Date.now();
    const completion = await client.chat.completions.create({
      model,
      temperature: 0,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'crm_intent', strict: true, schema }
      },
      messages: [
        { role: 'system', content: 'Extract a structured CRM update from the call transcript. Never invent missing values.' },
        { role: 'user', content: transcript }
      ]
    });

    const content = completion.choices[0]?.message?.content;
    if (!content) throw new Error('OpenAI returned no structured extraction');
    return {
      payload: JSON.parse(content) as Record<string, unknown>,
      model: completion.model,
      promptVersion: 'crm-intent-v1',
      latencyMs: Date.now() - startedAt,
      inputTokens: completion.usage?.prompt_tokens,
      outputTokens: completion.usage?.completion_tokens
    };
  };
}
