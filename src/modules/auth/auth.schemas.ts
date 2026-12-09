import { z } from 'zod';

const MIN_PASSWORD_LENGTH = 8;

export const credentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

export const registerSchema = z.object({
  email: z.email(),
  password: z.string().min(MIN_PASSWORD_LENGTH),
});

export const changePasswordSchema = z.object({
  password: z.string().min(1),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH),
});
