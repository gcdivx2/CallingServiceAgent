import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  publicBaseUrl: required('PUBLIC_BASE_URL'),
  deepgramApiKey: required('DEEPGRAM_API_KEY'),
  openaiApiKey: required('OPENAI_API_KEY'),
  openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
  makeWebhookUrl: required('MAKE_WEBHOOK_URL'),
  makeWebhookSecret: required('MAKE_WEBHOOK_SECRET'),
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
  databaseUrl: process.env.DATABASE_URL,
  pgSslMode: process.env.PGSSLMODE
};
