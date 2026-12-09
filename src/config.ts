import { z } from 'zod';

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  // Browser origins allowed to call the API (comma-separated).
  CORS_ORIGIN: z
    .string()
    .default('http://localhost:3001')
    .transform((value) => value.split(',').map((origin) => origin.trim())),
  DATABASE_URL: z.string().min(1),
  // openssl rand -base64 32
  JWT_SECRET: z.string().min(32),
  // Optional so the app starts without it; the AI client is then not created.
  OPENAI_API_KEY: z.string().min(1).optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

// Throws with every invalid key listed, so startup fails with a clear message.
export function loadConfig(env: Record<string, string | undefined>): Config {
  return ConfigSchema.parse(env);
}
