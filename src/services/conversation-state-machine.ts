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

export class IncompleteConversationStateError extends Error {
  constructor(state: ConversationState, missingFields: string[]) {
    super(`Cannot leave ${state}; missing required fields: ${missingFields.join(', ')}`);
    this.name = 'IncompleteConversationStateError';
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

export function mergeConversationFacts(current: ConversationFacts, incoming?: ConversationFacts): ConversationFacts {
  if (!incoming) return { ...current };
  const merged = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== null && value !== undefined && value !== '') {
      merged[key] = value;
    }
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
    return facts.confirmed === undefined ? ['confirmed'] : [];
  }
  return [];
}

export function applyConversationTurn(
  currentState: ConversationState,
  facts: ConversationFacts,
  proposal: ConversationTurnProposal = {}
): { state: ConversationState; facts: ConversationFacts; missingFields: string[] } {
  if (TERMINAL_STATES.has(currentState)) {
    return { state: currentState, facts: mergeConversationFacts(facts, proposal.extractedFacts), missingFields: [] };
  }

  const mergedFacts = mergeConversationFacts(facts, proposal.extractedFacts);
  if (mergedFacts.humanAssistanceRequested === true) {
    validateConversationTransition(currentState, 'escalated');
    return { state: 'escalated', facts: mergedFacts, missingFields: [] };
  }

  let nextState = currentState;
  if (proposal.suggestedState) {
    if (!isConversationState(proposal.suggestedState)) {
      throw new InvalidConversationTransitionError(currentState, proposal.suggestedState);
    }

    if (proposal.suggestedState !== currentState) {
      validateConversationTransition(currentState, proposal.suggestedState);

      if (proposal.suggestedState !== 'escalated') {
        const missingFields = getMissingConversationFields(currentState, mergedFacts);
        if (missingFields.length > 0) {
          throw new IncompleteConversationStateError(currentState, missingFields);
        }
      }
      nextState = proposal.suggestedState;
    }
  } else {
    const missing = getMissingConversationFields(currentState, mergedFacts);
    if (missing.length === 0) {
      const advance: Partial<Record<ConversationState, ConversationState>> = {
        greeted: 'identify_service',
        identify_service: 'identify_location',
        identify_location: 'collect_caller_details',
        collect_caller_details: 'assess_urgency',
        assess_urgency: 'offer_next_step',
        offer_next_step: 'confirm_action',
        confirm_action: 'completed'
      };
      if (advance[currentState]) nextState = advance[currentState]!;
    }
  }

  if (nextState !== currentState) {
    validateConversationTransition(currentState, nextState);
  }
  return { state: nextState, facts: mergedFacts, missingFields: getMissingConversationFields(nextState, mergedFacts) };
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
