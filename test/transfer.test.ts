import { describe, expect, it } from 'vitest';
import { transferTwiml } from '../src/services/transfer.js';
import { buildCallSummary } from '../src/services/call-summary.js';

describe('call transfer', () => {
  it('dials the person, then tells the caller what happens if no one answers', () => {
    const twiml = transferTwiml('+18035550142');
    expect(twiml).toContain('<Dial timeout="20">+18035550142</Dial>');
    expect(twiml.indexOf('<Say>')).toBeGreaterThan(twiml.indexOf('</Dial>'));
    expect(twiml).toContain('someone will call you back');
  });

  it('says in the summary that the call was transferred', () => {
    const { text } = buildCallSummary({ state: 'escalated', facts: { humanAssistanceRequested: true }, transferredTo: '+18035550142' });
    expect(text).toContain('The call was transferred to +18035550142.');
    expect(text).not.toContain('follow up with this caller personally');
  });
});
