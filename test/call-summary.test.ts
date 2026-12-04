import { describe, expect, it } from 'vitest';
import { buildCallSummary } from '../src/services/call-summary.js';

describe('buildCallSummary', () => {
  it('summarizes a completed call from its facts', () => {
    const { subject, text } = buildCallSummary({
      from: '+18035550142',
      state: 'completed',
      facts: {
        callerName: 'Jane Smith', callerPhone: '(803) 555-0142', address: '12 Oak Street',
        serviceCategory: 'plumbing', problemDescription: 'Kitchen sink is leaking', urgency: 'normal',
        callbackPreference: 'this afternoon', confirmed: true
      }
    });
    expect(subject).toBe('New plumbing call from Jane Smith');
    expect(text).toContain('Address: 12 Oak Street');
    expect(text).toContain('Wants a call back: this afternoon');
    expect(text).toContain('The caller confirmed the next step.');
    expect(text).not.toContain('EMERGENCY');
  });

  it('flags an emergency and lists what a cut-off call still needs', () => {
    const { subject, text } = buildCallSummary({
      from: '+18035550142',
      state: 'collect_caller_details',
      facts: { hazard: 'gas_or_carbon_monoxide', urgency: 'critical' },
      missingFields: ['callerName', 'callerPhone']
    });
    expect(subject).toBe('EMERGENCY: New service call from +18035550142');
    expect(text).toContain('Hazard: gas or carbon monoxide');
    expect(text).toContain('Call ended before it was finished (last step: collect caller details).');
    expect(text).toContain('Still needed: name, phone number');
  });
});
