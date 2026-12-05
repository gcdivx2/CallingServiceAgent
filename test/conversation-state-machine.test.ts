import { describe, expect, it } from 'vitest';
import {
  applyConversationTurn,
  ConversationStateManager,
  getMissingConversationFields,
  getRemainingFields,
  InvalidConversationTransitionError,
  mergeConversationFacts,
  nextQuestion,
  validateConversationTransition
} from '../src/services/conversation-state-machine.js';

describe('ConversationStateMachine', () => {
  it('starts at greeted and advances deterministically', () => {
    const result = applyConversationTurn('greeted', {});
    expect(result.state).toBe('identify_service');
  });

  it('rejects skipped transitions', () => {
    expect(() => validateConversationTransition('greeted', 'confirm_action'))
      .toThrow(InvalidConversationTransitionError);
  });

  it('does not skip incomplete required facts', () => {
    const result = applyConversationTurn('identify_service', {});
    expect(result.state).toBe('identify_service');
    expect(result.missingFields).toEqual(['serviceCategory', 'problemDescription']);
  });

  it('merges facts and advances when the state is complete', () => {
    const facts = mergeConversationFacts({}, {
      serviceCategory: 'plumbing',
      problemDescription: 'Leaking pipe'
    });
    expect(getMissingConversationFields('identify_service', facts)).toEqual([]);

    const result = applyConversationTurn('identify_service', facts);
    expect(result.state).toBe('identify_location');
  });

  it('allows only valid requested transitions', () => {
    const result = applyConversationTurn('offer_next_step', {
      callbackPreference: 'Call back today'
    }, { suggestedState: 'confirm_action' });
    expect(result.state).toBe('confirm_action');
  });

  it('escalates immediately for human assistance', () => {
    const result = applyConversationTurn('collect_caller_details', {}, {
      extractedFacts: { humanAssistanceRequested: true }
    });
    expect(result.state).toBe('escalated');
  });

  it('keeps terminal states terminal', () => {
    expect(applyConversationTurn('completed', {}, {
      suggestedState: 'identify_location'
    }).state).toBe('completed');
  });

  it('ignores AI-suggested advancement when required facts are missing', () => {
    const result = applyConversationTurn('identify_service', {}, {
      suggestedState: 'confirm_action'
    });
    expect(result.state).toBe('identify_service');
  });

  it('does not throw or move back on the fallback greeted suggestion', () => {
    const result = applyConversationTurn('collect_caller_details', { callerName: 'Jane' }, {
      suggestedState: 'greeted'
    });
    expect(result.state).toBe('collect_caller_details');
    expect(result.missingFields).toEqual(['callerPhone']);
  });

  it('advances through every step already answered in one turn', () => {
    const result = applyConversationTurn('greeted', {}, {
      extractedFacts: {
        serviceCategory: 'plumbing',
        problemDescription: 'Burst pipe',
        address: '12 Oak St',
        callerName: 'Jane',
        callerPhone: '5550142',
        urgency: 'high'
      }
    });
    expect(result.state).toBe('offer_next_step');
  });

  it('lists everything still to collect, in asking order', () => {
    expect(getRemainingFields('identify_location', {
      serviceCategory: 'plumbing', problemDescription: 'Leak', address: '12 Oak St', urgency: 'normal'
    })).toEqual(['callerName', 'callerPhone', 'callbackOrAppointmentPreference', 'confirmed']);
    expect(getRemainingFields('escalated', {})).toEqual([]);
  });

  it('asks for the first missing fact of the current step', () => {
    expect(nextQuestion('identify_service', {})).toBe("Can you tell me what's going on?");
    expect(nextQuestion('identify_location', { serviceCategory: 'plumbing' })).toBe("What's the address where you need the service?");
    expect(nextQuestion('collect_caller_details', { callerName: 'Jane' })).toBe("What's the best phone number to reach you?");
  });

  it('asks for the address before the name after the problem is described', () => {
    const turn = applyConversationTurn('greeted', {}, {
      extractedFacts: { serviceCategory: 'plumbing', problemDescription: 'Sink leaking' }
    });
    expect(nextQuestion(turn.state, turn.facts)).toBe("What's the address where you need the service?");
  });

  it('reads back the choice to confirm, and keeps collecting contact details after escalation', () => {
    expect(nextQuestion('confirm_action', { callbackPreference: 'tomorrow morning' }))
      .toBe("Just to confirm, you'd like a call back tomorrow morning. Is that right?");
    expect(nextQuestion('escalated', { callerName: 'Jane' })).toBe("What's the best phone number to reach you?");
    expect(nextQuestion('escalated', { callerName: 'Jane', callerPhone: '5550142', address: '12 Oak St' }))
      .toBe("Thank you, I've noted everything.");
  });

  it('offers the caller ID as the phone number and takes a yes as that number', () => {
    const facts = { serviceCategory: 'plumbing', problemDescription: 'leak', address: '12 Oak Street', callerName: 'Jane', callerId: '+18035550142' };
    expect(nextQuestion('collect_caller_details', facts))
      .toBe("Is the number you're calling from, 8 0 3, 5 5 5, 0 1 4 2, the best one to reach you?");

    const yes = applyConversationTurn('collect_caller_details', facts, { extractedFacts: { confirmed: true } });
    expect(yes.facts.callerPhone).toBe('(803) 555-0142');
    expect(yes.facts.confirmed).toBeUndefined();
    expect(yes.state).not.toBe('collect_caller_details');

    const copied = applyConversationTurn('collect_caller_details', facts, { extractedFacts: { confirmed: true, callerPhone: '+18035550142' } });
    expect(copied.facts.callerPhone).toBe('(803) 555-0142');
  });

  it('asks for a number when the caller says no, or gives a different one', () => {
    const facts = { serviceCategory: 'plumbing', problemDescription: 'leak', address: '12 Oak Street', callerName: 'Jane', callerId: '+18035550142' };
    const no = applyConversationTurn('collect_caller_details', facts, { extractedFacts: { confirmed: false } });
    expect(no.facts.callerPhone).toBeUndefined();
    expect(nextQuestion(no.state, no.facts)).toBe("What's the best phone number to reach you?");

    const other = applyConversationTurn('collect_caller_details', facts, { extractedFacts: { confirmed: true, callerPhone: '803 555 9999' } });
    expect(other.facts.callerPhone).toBe('803 555 9999');
  });

  it('asks the plain phone question without a US caller ID', () => {
    const facts = { serviceCategory: 'plumbing', problemDescription: 'leak', address: '12 Oak Street', callerName: 'Jane' };
    expect(nextQuestion('collect_caller_details', { ...facts, callerId: 'anonymous' })).toBe("What's the best phone number to reach you?");
    expect(applyConversationTurn('collect_caller_details', facts, { extractedFacts: { confirmed: true } }).facts.callerPhone).toBeUndefined();
  });

  it('files a call back as a callback even when the model calls it an appointment', () => {
    const both = applyConversationTurn('offer_next_step', {}, { extractedFacts: { callbackPreference: 'this afternoon', appointmentPreference: 'callback this afternoon' } });
    expect(both.facts.callbackPreference).toBe('this afternoon');
    expect(both.facts.appointmentPreference).toBeUndefined();

    const misfiled = applyConversationTurn('offer_next_step', {}, { extractedFacts: { appointmentPreference: 'a call back tomorrow' } });
    expect(misfiled.facts.callbackPreference).toBe('a call back tomorrow');

    const visit = applyConversationTurn('offer_next_step', {}, { extractedFacts: { appointmentPreference: 'Tuesday morning' } });
    expect(visit.facts.appointmentPreference).toBe('Tuesday morning');
  });

  it('reads back the name and address, and reads again after a correction', () => {
    const facts = {
      serviceCategory: 'plumbing', problemDescription: 'leak', address: '12 Oak Street', callerName: 'James Smith',
      callerPhone: '(803) 555-0142', urgency: 'normal' as const, callbackPreference: 'this afternoon'
    };
    expect(nextQuestion('confirm_action', facts))
      .toBe("Just to confirm, I have James Smith at 12 Oak Street, and you'd like a call back this afternoon. Is that right?");

    const no = applyConversationTurn('confirm_action', facts, { extractedFacts: { confirmed: false } });
    expect(no.state).toBe('confirm_action');
    expect(nextQuestion(no.state, no.facts)).toBe('Sorry about that. What should I change?');

    const corrected = applyConversationTurn('confirm_action', no.facts, { extractedFacts: { callerName: 'Jane Smith' } });
    expect(corrected.state).toBe('confirm_action');
    expect(nextQuestion(corrected.state, corrected.facts)).toContain('I have Jane Smith at 12 Oak Street');

    const correctedInOneGo = applyConversationTurn('confirm_action', facts, { extractedFacts: { confirmed: false, callerName: 'Jane Smith' } });
    expect(nextQuestion(correctedInOneGo.state, correctedInOneGo.facts)).toContain('I have Jane Smith');

    const yes = applyConversationTurn('confirm_action', corrected.facts, { extractedFacts: { confirmed: true, address: '12 Oak St' } });
    expect(yes.state).toBe('completed');
  });

  it('never downgrades urgency', () => {
    expect(mergeConversationFacts({ urgency: 'critical' }, { urgency: 'normal' }).urgency).toBe('critical');
    expect(mergeConversationFacts({ urgency: 'normal' }, { urgency: 'critical' }).urgency).toBe('critical');
  });

  it('completes only when the caller confirms at the confirm step', () => {
    const early = applyConversationTurn('offer_next_step', {}, {
      extractedFacts: { callbackPreference: 'Tomorrow morning', confirmed: true }
    });
    expect(early.state).toBe('confirm_action');
    expect(early.facts.confirmed).toBeUndefined();

    expect(applyConversationTurn('confirm_action', early.facts, {
      extractedFacts: { confirmed: false }
    }).state).toBe('confirm_action');
    expect(applyConversationTurn('confirm_action', early.facts, {
      extractedFacts: { confirmed: true }
    }).state).toBe('completed');
  });

  it('allows AI-suggested advancement when required facts are complete', () => {
    const result = applyConversationTurn('identify_service', {
      serviceCategory: 'plumbing',
      problemDescription: 'Leaking pipe'
    }, { suggestedState: 'identify_location' });
    expect(result.state).toBe('identify_location');
  });

  it('allows AI to keep the current state for clarification', () => {
    const result = applyConversationTurn('identify_service', {}, {
      suggestedState: 'identify_service'
    });
    expect(result.state).toBe('identify_service');
  });

  it('allows escalation suggestions without requiring collected facts', () => {
    const result = applyConversationTurn('greeted', {}, {
      suggestedState: 'escalated'
    });
    expect(result.state).toBe('escalated');
  });

  it('does not increment turn_count for a duplicate turn sequence', async () => {
    let turnCount = 0;
    let state = 'greeted';
    const processedSequences = new Set<number>();

    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM conversation_states cs') && sql.includes('FOR UPDATE OF cs')) {
          return { rows: [{
            call_id: 'call-uuid',
            state,
            facts: {},
            missing_fields: [],
            last_agent_question: null,
            awaiting_field: null,
            turn_count: turnCount,
            prompt_version: 'voice-agent-v1',
            model: null
          }] };
        }
        if (sql.includes('INSERT INTO conversation_state_turns')) {
          const sequence = params[1] as number;
          if (processedSequences.has(sequence)) return { rows: [], rowCount: 0 };
          processedSequences.add(sequence);
          return { rows: [{ turn_sequence: sequence }], rowCount: 1 };
        }
        if (sql.includes('UPDATE conversation_states cs')) {
          state = params[1] as string;
          turnCount += 1;
          return { rows: [{
            call_id: 'call-uuid',
            state,
            facts: params[2],
            missing_fields: params[3],
            last_agent_question: null,
            awaiting_field: null,
            turn_count: turnCount,
            prompt_version: 'voice-agent-v1',
            model: null
          }] };
        }
        return { rows: [], rowCount: 1 };
      },
      release: () => undefined
    };

    const database = {
      connect: async () => client
    };
    const manager = new ConversationStateManager(database as never);

    const first = await manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 1);
    const duplicate = await manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 1);

    expect(first.turnCount).toBe(1);
    expect(duplicate.turnCount).toBe(1);
  });

  it('reloads persisted state by call SID', async () => {
    const database = {
      query: async () => ({ rows: [{
        call_id: 'call-uuid',
        state: 'collect_caller_details',
        facts: { callerName: 'Sam' },
        missing_fields: ['callerPhone'],
        last_agent_question: 'What callback number should we use?',
        awaiting_field: 'callerPhone',
        turn_count: 4,
        prompt_version: 'voice-agent-v1',
        model: 'gpt-4o-mini'
      }] })
    };

    const manager = new ConversationStateManager(database as never);
    const reloaded = await manager.load('call-sid');

    expect(reloaded).toMatchObject({
      callId: 'call-uuid',
      state: 'collect_caller_details',
      facts: { callerName: 'Sam' },
      missingFields: ['callerPhone'],
      turnCount: 4
    });
  });

  it('returns undefined when no persisted state exists', async () => {
    const database = { query: async () => ({ rows: [] }) };
    const manager = new ConversationStateManager(database as never);

    await expect(manager.load('unknown-call')).resolves.toBeUndefined();
  });

  it('serializes concurrent turns for the same call', async () => {
    let turnCount = 0;
    let state = 'greeted';
    const processedSequences = new Set<number>();

    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM conversation_states cs') && sql.includes('FOR UPDATE OF cs')) {
          return { rows: [{
            call_id: 'call-uuid', state, facts: {}, missing_fields: [],
            last_agent_question: null, awaiting_field: null, turn_count: turnCount,
            prompt_version: 'voice-agent-v1', model: null
          }] };
        }
        if (sql.includes('INSERT INTO conversation_state_turns')) {
          const sequence = params[1] as number;
          if (processedSequences.has(sequence)) return { rows: [], rowCount: 0 };
          processedSequences.add(sequence);
          return { rows: [{ turn_sequence: sequence }], rowCount: 1 };
        }
        if (sql.includes('UPDATE conversation_states cs')) {
          state = params[1] as string;
          turnCount += 1;
          await Promise.resolve();
          return { rows: [{
            call_id: 'call-uuid', state, facts: params[2], missing_fields: params[3],
            last_agent_question: null, awaiting_field: null, turn_count: turnCount,
            prompt_version: 'voice-agent-v1', model: null
          }] };
        }
        return { rows: [], rowCount: 1 };
      },
      release: () => undefined
    };

    const database = { connect: async () => client };
    const manager = new ConversationStateManager(database as never);

    const results = await Promise.all([
      manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 1),
      manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 2)
    ]);

    expect(results.map(result => result.turnCount)).toEqual([1, 2]);
  });

  it('rejects malformed turn sequences', async () => {
    const client = {
      query: async () => ({ rows: [] }),
      release: () => undefined
    };
    const database = { connect: async () => client };
    const manager = new ConversationStateManager(database as never);

    await expect(manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 1.5))
      .rejects.toThrow('turnSequence must be a positive integer');
  });

  it('does not increment turn_count for a duplicate turn sequence', async () => {
    let turnCount = 0;
    let state = 'greeted';
    const processedSequences = new Set<number>();

    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM conversation_states cs') && sql.includes('FOR UPDATE OF cs')) {
          return { rows: [{
            call_id: 'call-uuid',
            state,
            facts: {},
            missing_fields: [],
            last_agent_question: null,
            awaiting_field: null,
            turn_count: turnCount,
            prompt_version: 'voice-agent-v1',
            model: null
          }] };
        }
        if (sql.includes('INSERT INTO conversation_state_turns')) {
          const sequence = params[1] as number;
          if (processedSequences.has(sequence)) return { rows: [], rowCount: 0 };
          processedSequences.add(sequence);
          return { rows: [{ turn_sequence: sequence }], rowCount: 1 };
        }
        if (sql.includes('UPDATE conversation_states cs')) {
          state = params[1] as string;
          turnCount += 1;
          return { rows: [{
            call_id: 'call-uuid',
            state,
            facts: params[2],
            missing_fields: params[3],
            last_agent_question: null,
            awaiting_field: null,
            turn_count: turnCount,
            prompt_version: 'voice-agent-v1',
            model: null
          }] };
        }
        return { rows: [], rowCount: 1 };
      },
      release: () => undefined
    };

    const database = {
      connect: async () => client
    };
    const manager = new ConversationStateManager(database as never);

    const first = await manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 1);
    const duplicate = await manager.processTurn('call-sid', {}, 'voice-agent-v1', undefined, 1);

    expect(first.turnCount).toBe(1);
    expect(duplicate.turnCount).toBe(1);
  });
});
