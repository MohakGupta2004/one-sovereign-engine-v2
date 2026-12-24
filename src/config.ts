import { z } from 'zod';

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  // Browser origins allowed to call the API (comma-separated).
  CORS_ORIGIN: z
    .string()
    .default('http://localhost:3001,http://localhost:3002')
    .transform((value) => value.split(',').map((origin) => origin.trim())),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  BROKER_USERNAME: z.string().min(1).default('admin'),
  BROKER_DEFAULT_PASSWORD: z.string().min(8).default('ChangeMe123!'),
  // Optional so the app starts without it; the AI client is then not created.
  OPENAI_API_KEY: z.string().min(1).optional(),
  // Document storage. Uploads answer 503 until all three are set; empty counts as unset.
  GCS_BUCKET: z.string().optional(),
  GCS_ACCESS_KEY_ID: z.string().optional(),
  GCS_SECRET_ACCESS_KEY: z.string().optional(),
  // Email through Resend. Sending answers 503 until both are set; empty counts as unset.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  // Seals signed consents (HMAC-SHA256). Set it in production and never change it, or older seals
  // stop checking out. Unset or empty, a key derived from JWT_SECRET is used.
  CONSENT_SEAL_KEY: z.union([z.literal(''), z.string().min(32)]).optional(),
  // The borrower app: the links in emails open it.
  BORROWER_APP_URL: z
    .url()
    .default('http://localhost:3002')
    .transform((url) => url.replace(/\/+$/, '')),
});

export type Config = z.infer<typeof ConfigSchema>;

// Throws with every invalid key listed, so startup fails with a clear message.
export function loadConfig(env: Record<string, string | undefined>): Config {
  return ConfigSchema.parse(env);
}
