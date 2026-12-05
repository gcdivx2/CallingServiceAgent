import OpenAI from 'openai';

export const TURN_INTENTS = ['service_request', 'information', 'callback', 'appointment', 'human_assistance', 'unknown'] as const;
export const TURN_URGENCIES = ['low', 'normal', 'high', 'critical'] as const;
export const SUGGESTED_ACTIONS = ['continue_collection', 'offer_callback', 'offer_appointment', 'escalate_human', 'complete', 'none'] as const;
export const SUGGESTED_STATES = ['greeted', 'identify_service', 'identify_location', 'collect_caller_details', 'assess_urgency', 'offer_next_step', 'confirm_action', 'completed', 'escalated'] as const;

export type TurnIntent = (typeof TURN_INTENTS)[number];
export type TurnUrgency = (typeof TURN_URGENCIES)[number];
export type SuggestedAction = (typeof SUGGESTED_ACTIONS)[number];
export type SuggestedState = (typeof SUGGESTED_STATES)[number];

export type TurnDecision = {
  intent: TurnIntent;
  urgency: TurnUrgency;
  nextQuestion: string;
  extractedFacts: {
    callerName: string | null;
    callerPhone: string | null;
    address: string | null;
    accessNotes: string | null;
    serviceCategory: string | null;
    problemDescription: string | null;
    callbackPreference: string | null;
    appointmentPreference: string | null;
    humanAssistanceRequested: boolean;
    confirmed: boolean | null;
  };
  missingFields: string[];
  suggestedAction: SuggestedAction;
  suggestedState: SuggestedState;
  requiresHuman: boolean;
  confidence: number;
};

export type TurnDecisionResult = {
  payload: TurnDecision;
  model: string;
  promptVersion: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
};

export class MalformedTurnDecisionError extends Error {
  constructor(reason: string) {
    super(`Malformed turn decision: ${reason}`);
    this.name = 'MalformedTurnDecisionError';
  }
}

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    intent: { type: 'string', enum: [...TURN_INTENTS] },
    urgency: { type: 'string', enum: [...TURN_URGENCIES] },
    nextQuestion: { type: 'string' },
    extractedFacts: {
      type: 'object',
      additionalProperties: false,
      properties: {
        callerName: { type: ['string', 'null'] },
        callerPhone: { type: ['string', 'null'] },
        address: { type: ['string', 'null'] },
        accessNotes: { type: ['string', 'null'] },
        serviceCategory: { type: ['string', 'null'] },
        problemDescription: { type: ['string', 'null'] },
        callbackPreference: { type: ['string', 'null'] },
        appointmentPreference: { type: ['string', 'null'] },
        humanAssistanceRequested: { type: 'boolean' },
        confirmed: { type: ['boolean', 'null'] }
      },
      required: ['callerName', 'callerPhone', 'address', 'accessNotes', 'serviceCategory', 'problemDescription', 'callbackPreference', 'appointmentPreference', 'humanAssistanceRequested', 'confirmed']
    },
    missingFields: { type: 'array', items: { type: 'string' } },
    suggestedAction: { type: 'string', enum: [...SUGGESTED_ACTIONS] },
    suggestedState: { type: 'string', enum: [...SUGGESTED_STATES] },
    requiresHuman: { type: 'boolean' },
    confidence: { type: 'number', minimum: 0, maximum: 1 }
  },
  required: ['intent', 'urgency', 'nextQuestion', 'extractedFacts', 'missingFields', 'suggestedAction', 'suggestedState', 'requiresHuman', 'confidence']
} as const;

export function validateTurnDecision(value: unknown): TurnDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MalformedTurnDecisionError('decision must be an object');
  }
  const decision = value as Record<string, unknown>;
  const stringEnum = (field: string, allowed: readonly string[]) => {
    if (typeof decision[field] !== 'string' || !allowed.includes(decision[field] as string)) {
      throw new MalformedTurnDecisionError(`invalid ${field}`);
    }
  };

  stringEnum('intent', TURN_INTENTS);
  stringEnum('urgency', TURN_URGENCIES);
  stringEnum('suggestedAction', SUGGESTED_ACTIONS);
  stringEnum('suggestedState', SUGGESTED_STATES);

  if (typeof decision.nextQuestion !== 'string') throw new MalformedTurnDecisionError('invalid nextQuestion');
  if (typeof decision.requiresHuman !== 'boolean') throw new MalformedTurnDecisionError('invalid requiresHuman');
  if (typeof decision.confidence !== 'number' || !Number.isFinite(decision.confidence) || decision.confidence < 0 || decision.confidence > 1) {
    throw new MalformedTurnDecisionError('invalid confidence');
  }
  if (!Array.isArray(decision.missingFields) || !decision.missingFields.every(field => typeof field === 'string')) {
    throw new MalformedTurnDecisionError('invalid missingFields');
  }

  if (!decision.extractedFacts || typeof decision.extractedFacts !== 'object' || Array.isArray(decision.extractedFacts)) {
    throw new MalformedTurnDecisionError('invalid extractedFacts');
  }
  const facts = decision.extractedFacts as Record<string, unknown>;
  const nullableStrings = ['callerName', 'callerPhone', 'address', 'accessNotes', 'serviceCategory', 'problemDescription', 'callbackPreference', 'appointmentPreference'];
  for (const field of nullableStrings) {
    if (facts[field] !== null && typeof facts[field] !== 'string') {
      throw new MalformedTurnDecisionError(`invalid extractedFacts.${field}`);
    }
  }
  if (typeof facts.humanAssistanceRequested !== 'boolean') {
    throw new MalformedTurnDecisionError('invalid extractedFacts.humanAssistanceRequested');
  }
  if (facts.confirmed !== null && typeof facts.confirmed !== 'boolean') {
    throw new MalformedTurnDecisionError('invalid extractedFacts.confirmed');
  }

  return {
    intent: decision.intent as TurnIntent,
    urgency: decision.urgency as TurnUrgency,
    nextQuestion: decision.nextQuestion,
    extractedFacts: {
      callerName: facts.callerName as string | null,
      callerPhone: facts.callerPhone as string | null,
      address: facts.address as string | null,
      accessNotes: facts.accessNotes as string | null,
      serviceCategory: facts.serviceCategory as string | null,
      problemDescription: facts.problemDescription as string | null,
      callbackPreference: facts.callbackPreference as string | null,
      appointmentPreference: facts.appointmentPreference as string | null,
      humanAssistanceRequested: facts.humanAssistanceRequested,
      confirmed: facts.confirmed as boolean | null
    },
    missingFields: [...decision.missingFields] as string[],
    suggestedAction: decision.suggestedAction as SuggestedAction,
    suggestedState: decision.suggestedState as SuggestedState,
    requiresHuman: decision.requiresHuman,
    confidence: decision.confidence
  };
}

export function conservativeTurnFallback(): TurnDecision {
  return {
    intent: 'unknown',
    urgency: 'normal',
    nextQuestion: 'Could you repeat that more slowly so I can make sure I understand?',
    extractedFacts: {
      callerName: null,
      callerPhone: null,
      address: null,
      accessNotes: null,
      serviceCategory: null,
      problemDescription: null,
      callbackPreference: null,
      appointmentPreference: null,
      humanAssistanceRequested: false,
      confirmed: null
    },
    missingFields: ['callerIntent'],
    suggestedAction: 'continue_collection',
    suggestedState: 'greeted',
    requiresHuman: false,
    confidence: 0
  };
}

export type TurnContext = {
  state: string;
  knownFacts: Record<string, unknown>;
  stillNeeded: string[];
  agentAsked?: string;
};

const SYSTEM_PROMPT = 'Make one conservative structured turn decision from the caller transcript. Never invent facts. '
  + 'Extract facts from this transcript only. Classify serviceCategory yourself (for example plumbing, HVAC, electrical, roofing) from the problem the caller describes. '
  + 'When call context is given, nextQuestion must ask for the first item in stillNeeded that this transcript does not answer, '
  + 'and must never ask again for anything in knownFacts. Ask one short, friendly question in plain words, never using field names. '
  + 'Set callbackPreference when the caller wants someone to call them back (with any time they give); set appointmentPreference only when they want a visit booked. Never set both from the same words. '
  + 'If the caller corrects something agentAsked read back (such as their name or address), return the corrected value. '
  + 'Set confirmed to true only if the caller explicitly says yes to agentAsked (such as the proposed next step or the number offered), false if they say no, otherwise null.';

export function buildTurnMessages(transcript: string, context?: TurnContext) {
  return [
    { role: 'system' as const, content: SYSTEM_PROMPT },
    ...(context ? [{ role: 'system' as const, content: `Call context: ${JSON.stringify(context)}` }] : []),
    { role: 'user' as const, content: transcript }
  ];
}

export function createOpenAI(apiKey: string, model: string) {
  // The SDK default is 10 minutes plus 2 retries: on a live call, give up after 4 s and ask the caller to repeat.
  const client = new OpenAI({ apiKey, timeout: 4000, maxRetries: 0 });

  return async (transcript: string, context?: TurnContext): Promise<TurnDecisionResult> => {
    const startedAt = Date.now();
    try {
      const completion = await client.chat.completions.create({
        model,
        // GPT-5.x models reason by default, which adds seconds per turn; older models take temperature instead.
        // shortcut: gpt-5-mini/nano (no dot) reject both 'none' and temperature, so they fall back; add 'minimal' if ever chosen.
        // The cast is because openai SDK 5 types predate 'none'; the API accepts it.
        ...(model.startsWith('gpt-5.') ? { reasoning_effort: 'none' as unknown as 'minimal' } : { temperature: 0 }),
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'voice_turn_decision', strict: true, schema }
        },
        messages: buildTurnMessages(transcript, context)
      });

      const content = completion.choices[0]?.message?.content;
      if (!content) throw new MalformedTurnDecisionError('OpenAI returned no structured decision');

      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new MalformedTurnDecisionError('response is not valid JSON');
      }

      const payload = validateTurnDecision(parsed);
      return {
        payload,
        model: completion.model,
        promptVersion: 'voice-turn-v6',
        latencyMs: Date.now() - startedAt,
        inputTokens: completion.usage?.prompt_tokens,
        outputTokens: completion.usage?.completion_tokens
      };
    } catch (error) {
      // An outage or timeout gets the same conservative clarification as a malformed reply, so the turn is still recorded.
      if (!(error instanceof MalformedTurnDecisionError)) console.error('OpenAI turn decision failed', error);
      return {
        payload: conservativeTurnFallback(),
        model,
        promptVersion: error instanceof MalformedTurnDecisionError ? 'voice-turn-v6-fallback' : 'voice-turn-v6-error',
        latencyMs: Date.now() - startedAt
      };
    }
  };
}
