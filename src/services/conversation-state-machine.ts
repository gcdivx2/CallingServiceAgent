import type { Pool, PoolClient } from 'pg';

export const CONVERSATION_STATES = [
  'greeted',
  'identify_service',
  'identify_location',
  'collect_caller_details',
  'assess_urgency',
  'offer_next_step',
  'confirm_action',
  'completed',
  'escalated'
] as const;

export type ConversationState = (typeof CONVERSATION_STATES)[number];
export type ConversationFacts = Record<string, unknown> & {
  callerName?: string;
  callerPhone?: string;
  address?: string;
  accessNotes?: string;
  serviceCategory?: string;
  problemDescription?: string;
  urgency?: 'low' | 'normal' | 'high' | 'critical';
  callbackPreference?: string;
  appointmentPreference?: string;
  humanAssistanceRequested?: boolean;
  confirmed?: boolean;
  callerId?: string; // Twilio caller ID, offered back to the caller as their callback number
  callerIdDeclined?: boolean;
};

export type ConversationTurnProposal = {
  suggestedState?: ConversationState;
  extractedFacts?: ConversationFacts;
  nextQuestion?: string;
  awaitingField?: string;
};

export type PersistedConversationState = {
  callId: string;
  state: ConversationState;
  facts: ConversationFacts;
  missingFields: string[];
  lastAgentQuestion: string | null;
  awaitingField: string | null;
  turnCount: number;
  promptVersion: string;
  model: string | null;
};

export class InvalidConversationTransitionError extends Error {
  constructor(current: ConversationState, next: ConversationState) {
    super(`Invalid conversation state transition: ${current} -> ${next}`);
    this.name = 'InvalidConversationTransitionError';
  }
}

const TERMINAL_STATES = new Set<ConversationState>(['completed', 'escalated']);

const ALLOWED_TRANSITIONS: Record<ConversationState, ReadonlySet<ConversationState>> = {
  greeted: new Set(['identify_service', 'escalated']),
  identify_service: new Set(['identify_location', 'escalated']),
  identify_location: new Set(['collect_caller_details', 'escalated']),
  collect_caller_details: new Set(['assess_urgency', 'escalated']),
  assess_urgency: new Set(['offer_next_step', 'escalated']),
  offer_next_step: new Set(['confirm_action', 'escalated']),
  confirm_action: new Set(['completed', 'escalated']),
  completed: new Set(),
  escalated: new Set()
};

export function isConversationState(value: unknown): value is ConversationState {
  return typeof value === 'string' && (CONVERSATION_STATES as readonly string[]).includes(value);
}

export function validateConversationTransition(current: ConversationState, next: ConversationState): void {
  if (!ALLOWED_TRANSITIONS[current].has(next)) {
    throw new InvalidConversationTransitionError(current, next);
  }
}

const URGENCY_RANK: Record<string, number> = { low: 0, normal: 1, high: 2, critical: 3 };

export function mergeConversationFacts(current: ConversationFacts, incoming?: ConversationFacts): ConversationFacts {
  if (!incoming) return { ...current };
  const merged = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === null || value === undefined || value === '') continue;
    // Urgency only goes up: a later calm or unclear turn must not downgrade an emergency.
    if (key === 'urgency' && merged.urgency && URGENCY_RANK[value as string] <= URGENCY_RANK[merged.urgency]) continue;
    merged[key] = value;
  }
  return merged;
}

export function getMissingConversationFields(state: ConversationState, facts: ConversationFacts): string[] {
  if (state === 'identify_service') {
    return [
      ...(!facts.serviceCategory ? ['serviceCategory'] : []),
      ...(!facts.problemDescription ? ['problemDescription'] : [])
    ];
  }
  if (state === 'identify_location') {
    return !facts.address ? ['address'] : [];
  }
  if (state === 'collect_caller_details') {
    return [
      ...(!facts.callerName ? ['callerName'] : []),
      ...(!facts.callerPhone ? ['callerPhone'] : [])
    ];
  }
  if (state === 'assess_urgency') {
    return !facts.urgency ? ['urgency'] : [];
  }
  if (state === 'offer_next_step') {
    return !facts.callbackPreference && !facts.appointmentPreference
      ? ['callbackOrAppointmentPreference']
      : [];
  }
  if (state === 'confirm_action') {
    return facts.confirmed !== true ? ['confirmed'] : [];
  }
  return [];
}

const NEXT_STATE: Partial<Record<ConversationState, ConversationState>> = {
  greeted: 'identify_service',
  identify_service: 'identify_location',
  identify_location: 'collect_caller_details',
  collect_caller_details: 'assess_urgency',
  assess_urgency: 'offer_next_step',
  offer_next_step: 'confirm_action',
  confirm_action: 'completed'
};

// The model only sees the latest utterance, so its suggested state is advisory: only escalation is honored.
export function applyConversationTurn(
  currentState: ConversationState,
  facts: ConversationFacts,
  proposal: ConversationTurnProposal = {}
): { state: ConversationState; facts: ConversationFacts; missingFields: string[] } {
  const incoming = { ...proposal.extractedFacts };
  // A call back is not an appointment, even when the model files it as one.
  if (incoming.appointmentPreference && /call ?back/i.test(incoming.appointmentPreference)) {
    incoming.callbackPreference ??= incoming.appointmentPreference;
    delete incoming.appointmentPreference;
  }
  // A yes or no to the caller ID offer decides the phone number here, so the AI never has to copy it.
  const offeredCallerId = facts.callerId ?? incoming.callerId;
  if (offeredCallerId && nextQuestion(currentState, { ...facts, callerId: offeredCallerId }) === callerIdQuestion(offeredCallerId)) {
    // The AI sometimes copies the caller ID itself; store it the same way either way.
    const sameNumber = incoming.callerPhone?.replace(/\D/g, '').slice(-10) === offeredCallerId.slice(2);
    if ((incoming.confirmed === true && !incoming.callerPhone) || sameNumber) incoming.callerPhone = formatUsNumber(offeredCallerId);
    else if (incoming.confirmed === false && !incoming.callerPhone) incoming.callerIdDeclined = true;
  }
  // A "yes" only counts as confirmation of the next step when the agent is asking for it.
  if (currentState !== 'confirm_action') delete incoming.confirmed;
  const mergedFacts = mergeConversationFacts(facts, incoming);
  // Unless the caller said yes, a changed detail at the read-back is a correction: read it back again.
  if (currentState === 'confirm_action' && incoming.confirmed !== true
    && READ_BACK_FIELDS.some(field => incoming[field] && incoming[field] !== facts[field])) {
    delete mergedFacts.confirmed;
  }

  if (TERMINAL_STATES.has(currentState)) {
    return { state: currentState, facts: mergedFacts, missingFields: [] };
  }
  if (mergedFacts.humanAssistanceRequested === true || proposal.suggestedState === 'escalated') {
    return { state: 'escalated', facts: mergedFacts, missingFields: [] };
  }

  // Advance through every step whose required facts are already known.
  let state = currentState;
  while (NEXT_STATE[state] && getMissingConversationFields(state, mergedFacts).length === 0) {
    state = NEXT_STATE[state]!;
  }
  return { state, facts: mergedFacts, missingFields: getMissingConversationFields(state, mergedFacts) };
}

// The agent's next line comes from the state machine, not the model, so questions always follow
// the call order. Fixed wording also means the speech is cached and plays instantly.
const QUESTIONS: Record<string, string> = {
  serviceCategory: 'What kind of service do you need, like plumbing, heating, or electrical?',
  problemDescription: 'Can you tell me a bit about the problem?',
  address: "What's the address where you need the service?",
  callerName: 'Can I get your name, please?',
  callerPhone: "What's the best phone number to reach you?",
  urgency: 'How urgent is this? Is it happening right now, or can it wait a day or two?',
  callbackOrAppointmentPreference: 'Would you like someone to call you back, or would you prefer to schedule an appointment?'
};

const CLOSING = "Thank you, I've recorded everything. Have a good day.";
const ASK_CORRECTION = 'Sorry about that. What should I change?';
// Details the confirmation reads back, so the caller can catch a misheard name or address.
const READ_BACK_FIELDS = ['callerName', 'address', 'callbackPreference', 'appointmentPreference'] as const;
const ALL_NOTED = "Thank you, I've noted everything.";

export const FIXED_QUESTIONS = [...Object.values(QUESTIONS), "Can you tell me what's going on?", CLOSING, ALL_NOTED, ASK_CORRECTION];

// shortcut: US numbers only (+1 and 10 digits); others, and blocked caller IDs, get the plain phone question.
export function isUsNumber(value: string | undefined): value is string {
  return /^\+1\d{10}$/.test(value ?? '');
}

const formatUsNumber = (e164: string) => `(${e164.slice(2, 5)}) ${e164.slice(5, 8)}-${e164.slice(8)}`;

// Digits one by one, so the voice reads "eight zero three" rather than "eight hundred three".
export function callerIdQuestion(e164: string): string {
  const digits = (part: string) => part.split('').join(' ');
  return `Is the number you're calling from, ${digits(e164.slice(2, 5))}, ${digits(e164.slice(5, 8))}, ${digits(e164.slice(8))}, the best one to reach you?`;
}

function phoneQuestion(facts: ConversationFacts): string {
  return isUsNumber(facts.callerId) && !facts.callerIdDeclined ? callerIdQuestion(facts.callerId) : QUESTIONS.callerPhone;
}

export function nextQuestion(state: ConversationState, facts: ConversationFacts): string {
  if (state === 'completed') return CLOSING;
  if (state === 'escalated') {
    // Keep collecting the details someone will need to reach the caller.
    const missing = (['callerName', 'callerPhone', 'address'] as const).find(field => !facts[field]);
    if (missing === 'callerPhone') return phoneQuestion(facts);
    return missing ? QUESTIONS[missing] : ALL_NOTED;
  }
  const missing = getMissingConversationFields(state, facts);
  if (missing.includes('serviceCategory') && missing.includes('problemDescription')) {
    return "Can you tell me what's going on?";
  }
  if (missing[0] === 'confirmed') {
    if (facts.confirmed === false) return ASK_CORRECTION;
    const choice = facts.appointmentPreference ? `an appointment ${facts.appointmentPreference}` : `a call back ${facts.callbackPreference}`;
    const who = [facts.callerName, facts.address && `at ${facts.address}`].filter(Boolean).join(' ');
    return `Just to confirm, ${who ? `I have ${who}, and ` : ''}you'd like ${choice}. Is that right?`;
  }
  if (missing[0] === 'callerPhone') return phoneQuestion(facts);
  return QUESTIONS[missing[0]] ?? "Is there anything else I can help with?";
}

// Everything still to collect from this step to the end of the call, in the order the agent should ask.
export function getRemainingFields(state: ConversationState, facts: ConversationFacts): string[] {
  const remaining: string[] = [];
  for (let step: ConversationState | undefined = state; step; step = NEXT_STATE[step]) {
    remaining.push(...getMissingConversationFields(step, facts));
  }
  return remaining;
}

export class ConversationStateManager {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly database: Pool) {}

  async initialize(callSid: string, promptVersion: string, model?: string): Promise<PersistedConversationState> {
    return this.serialize(callSid, async () => {
      const client = await this.database.connect();
      try {
        await client.query('BEGIN');
        const state = await initializeStateRow(client, callSid, promptVersion, model);
        await client.query('COMMIT');
        return state;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
  }

  async load(callSid: string): Promise<PersistedConversationState | undefined> {
    const result = await this.database.query<{
      call_id: string;
      state: string;
      facts: ConversationFacts;
      missing_fields: string[];
      last_agent_question: string | null;
      awaiting_field: string | null;
      turn_count: number;
      prompt_version: string;
      model: string | null;
    }>(`
      SELECT cs.call_id, cs.state, cs.facts, cs.missing_fields,
             cs.last_agent_question, cs.awaiting_field, cs.turn_count,
             cs.prompt_version, cs.model
      FROM conversation_states cs
      JOIN calls c ON c.id = cs.call_id
      WHERE c.twilio_call_sid = $1
    `, [callSid]);

    return mapStateRow(result.rows[0]);
  }

  async processTurn(
    callSid: string,
    proposal: ConversationTurnProposal,
    promptVersion: string,
    model?: string,
    turnSequence?: number
  ): Promise<PersistedConversationState> {
    return this.serialize(callSid, async () => {
      const client = await this.database.connect();
      try {
        await client.query('BEGIN');
        if (turnSequence !== undefined && (!Number.isInteger(turnSequence) || turnSequence < 1)) {
          throw new Error('turnSequence must be a positive integer');
        }

        const current = await initializeStateRow(client, callSid, promptVersion, model);

        if (turnSequence !== undefined) {
          const marker = await client.query(`
            INSERT INTO conversation_state_turns (
              call_id, turn_sequence, state_before, proposal
            )
            SELECT c.id, $2, $3, $4::jsonb
            FROM calls c
            WHERE c.twilio_call_sid = $1
            ON CONFLICT (call_id, turn_sequence) DO NOTHING
          `, [callSid, turnSequence, current.state, JSON.stringify(proposal)]);

          if (marker.rowCount === 0) {
            await client.query('COMMIT');
            return current;
          }
        }

        const applied = applyConversationTurn(current.state, current.facts, proposal);
        const result = await client.query<{
          call_id: string;
          state: string;
          facts: ConversationFacts;
          missing_fields: string[];
          last_agent_question: string | null;
          awaiting_field: string | null;
          turn_count: number;
          prompt_version: string;
          model: string | null;
        }>(`
          UPDATE conversation_states cs
          SET state = $2,
              facts = $3::jsonb,
              missing_fields = $4,
              last_agent_question = COALESCE($5, cs.last_agent_question),
              awaiting_field = $6,
              turn_count = cs.turn_count + 1,
              prompt_version = $7,
              model = COALESCE($8, cs.model),
              updated_at = now()
          FROM calls c
          WHERE cs.call_id = c.id AND c.twilio_call_sid = $1
          RETURNING cs.call_id, cs.state, cs.facts, cs.missing_fields,
                    cs.last_agent_question, cs.awaiting_field, cs.turn_count,
                    cs.prompt_version, cs.model
        `, [
          callSid,
          applied.state,
          JSON.stringify(applied.facts),
          applied.missingFields,
          proposal.nextQuestion ?? null,
          proposal.awaitingField ?? null,
          promptVersion,
          model ?? null
        ]);

        const updated = mapStateRow(result.rows[0]);
        if (!updated) throw new Error(`Conversation state not found for call ${callSid}`);

        if (turnSequence !== undefined) {
          await client.query(`
            UPDATE conversation_state_turns cst
            SET state_after = $3
            FROM calls c
            WHERE cst.call_id = c.id
              AND c.twilio_call_sid = $1
              AND cst.turn_sequence = $2
          `, [callSid, turnSequence, updated.state]);
        }

        await client.query('COMMIT');
        return updated;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
  }

  private async serialize<T>(callSid: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(callSid) ?? Promise.resolve();
    const current = previous.then(operation, operation);
    this.locks.set(callSid, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(callSid) === current) this.locks.delete(callSid);
    }
  }
}

async function initializeStateRow(
  client: PoolClient,
  callSid: string,
  promptVersion: string,
  model?: string
): Promise<PersistedConversationState> {
  await client.query(`
    INSERT INTO conversation_states (
      call_id, company_id, state, facts, missing_fields,
      turn_count, prompt_version, model
    )
    SELECT c.id, c.company_id, 'greeted', '{}'::jsonb, '{}',
           0, $2, $3
    FROM calls c
    WHERE c.twilio_call_sid = $1
    ON CONFLICT (call_id) DO NOTHING
  `, [callSid, promptVersion, model ?? null]);

  const result = await client.query<{
    call_id: string;
    state: string;
    facts: ConversationFacts;
    missing_fields: string[];
    last_agent_question: string | null;
    awaiting_field: string | null;
    turn_count: number;
    prompt_version: string;
    model: string | null;
  }>(`
    SELECT cs.call_id, cs.state, cs.facts, cs.missing_fields,
           cs.last_agent_question, cs.awaiting_field, cs.turn_count,
           cs.prompt_version, cs.model
    FROM conversation_states cs
    JOIN calls c ON c.id = cs.call_id
    WHERE c.twilio_call_sid = $1
    FOR UPDATE OF cs
  `, [callSid]);

  const state = mapStateRow(result.rows[0]);
  if (!state) throw new Error(`Call not found or conversation state unavailable: ${callSid}`);
  return state;
}

function mapStateRow(row: {
  call_id: string;
  state: string;
  facts: ConversationFacts;
  missing_fields: string[];
  last_agent_question: string | null;
  awaiting_field: string | null;
  turn_count: number;
  prompt_version: string;
  model: string | null;
} | undefined): PersistedConversationState | undefined {
  if (!row) return undefined;
  if (!isConversationState(row.state)) throw new Error(`Unknown persisted conversation state: ${row.state}`);
  return {
    callId: row.call_id,
    state: row.state,
    facts: row.facts ?? {},
    missingFields: row.missing_fields ?? [],
    lastAgentQuestion: row.last_agent_question,
    awaitingField: row.awaiting_field,
    turnCount: row.turn_count,
    promptVersion: row.prompt_version,
    model: row.model
  };
}
