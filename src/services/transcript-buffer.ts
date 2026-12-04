export class TranscriptBuffer {
  private text = '';

  append(transcript: string): void {
    const next = transcript.trim();
    if (next && !this.text.endsWith(next)) {
      this.text = `${this.text} ${next}`.trim();
    }
  }

  take(): string {
    const result = this.text;
    this.text = '';
    return result;
  }

  read(): string {
    return this.text;
  }
}
