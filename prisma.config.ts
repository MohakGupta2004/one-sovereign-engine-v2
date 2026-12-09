import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Plain process.env so `prisma generate` (postinstall) works without a .env; migrate still needs it.
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
