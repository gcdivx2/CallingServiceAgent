function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

if (process.env.TRANSFER_PHONE && !/^\+\d{8,15}$/.test(process.env.TRANSFER_PHONE)) {
  throw new Error('TRANSFER_PHONE must be in E.164 format, for example +18035550142');
}

if (process.env.MAKE_WEBHOOK_URL && !process.env.MAKE_WEBHOOK_SECRET) {
  throw new Error('MAKE_WEBHOOK_SECRET is required when MAKE_WEBHOOK_URL is set');
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  // A trailing slash would make the signed URL "…app//voice/inbound" and fail every Twilio signature check.
  publicBaseUrl: required('PUBLIC_BASE_URL').replace(/\/+$/, ''),
  deepgramApiKey: required('DEEPGRAM_API_KEY'),
  openaiApiKey: required('OPENAI_API_KEY'),
  openaiModel: process.env.OPENAI_MODEL ?? 'gpt-5.4-mini',
  // Optional: without a Make webhook, turns are still captured in PostgreSQL.
  makeWebhookUrl: process.env.MAKE_WEBHOOK_URL,
  makeWebhookSecret: process.env.MAKE_WEBHOOK_SECRET,
  // Always required: without it nothing proves a request came from Twilio. Locally any value works with the fake caller.
  twilioAuthToken: required('TWILIO_AUTH_TOKEN'),
  // Optional: with all three set, escalated calls are transferred to this phone; otherwise the agent takes details.
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
  transferPhone: process.env.TRANSFER_PHONE,
  // Optional: without OWNER_EMAIL summaries are only saved; without RESEND_API_KEY emails are only logged.
  ownerEmail: process.env.OWNER_EMAIL,
  resendApiKey: process.env.RESEND_API_KEY,
  // Resend's shared test sender only delivers to the Resend account's own address; use a verified domain for others.
  emailFrom: process.env.EMAIL_FROM ?? 'Call Agent <onboarding@resend.dev>',
  databaseUrl: process.env.DATABASE_URL,
  pgSslMode: process.env.PGSSLMODE
};
