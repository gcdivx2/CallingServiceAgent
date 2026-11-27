import { describe, expect, it } from 'vitest';
import { TranscriptBuffer } from '../src/services/transcript-buffer.js';

describe('TranscriptBuffer', () => {
  it('appends and clears final transcript text', () => {
    const buffer = new TranscriptBuffer();
    buffer.append('Hello');
    buffer.append('my name is Sam');
    expect(buffer.read()).toBe('Hello my name is Sam');
    expect(buffer.take()).toBe('Hello my name is Sam');
    expect(buffer.read()).toBe('');
  });

  it('does not duplicate identical chunks', () => {
    const buffer = new TranscriptBuffer();
    buffer.append('Hello');
    buffer.append('Hello');
    expect(buffer.read()).toBe('Hello');
  });
});
