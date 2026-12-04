import { describe, expect, it } from 'vitest';
import twilio from 'twilio';
import { isValidStreamToken, isValidTwilioWebhook, streamToken } from '../src/services/twilio-auth.js';

const token = 'test-auth-token';
const url = 'https://agent.example.test/voice/inbound';
const params = { CallSid: 'CA123', From: '+15555550100', To: '+15555550199' };

describe('Twilio webhook signatures', () => {
  it('accepts a request signed with the auth token', () => {
    const signature = twilio.getExpectedTwilioSignature(token, url, params);
    expect(isValidTwilioWebhook(token, signature, url, params)).toBe(true);
  });

  it('rejects a missing signature, a wrong token, or changed fields', () => {
    const signature = twilio.getExpectedTwilioSignature(token, url, params);
    expect(isValidTwilioWebhook(token, undefined, url, params)).toBe(false);
    expect(isValidTwilioWebhook('other-token', signature, url, params)).toBe(false);
    expect(isValidTwilioWebhook(token, signature, url, { ...params, From: '+15555550111' })).toBe(false);
  });
});

describe('media stream tokens', () => {
  it('accepts only the token issued for that call', () => {
    const issued = streamToken(token, 'CA123');
    expect(isValidStreamToken(token, 'CA123', issued)).toBe(true);
    expect(isValidStreamToken(token, 'CA999', issued)).toBe(false);
    expect(isValidStreamToken(token, 'CA123', undefined)).toBe(false);
    expect(isValidStreamToken(token, 'CA123', 'short')).toBe(false);
    expect(isValidStreamToken(token, '', issued)).toBe(false);
  });
});
