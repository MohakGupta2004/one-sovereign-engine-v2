import { z } from 'zod';

function isValidUsername(value: string): boolean {
  for (const char of value) {
    const isLetter = (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z');
    const isDigit = char >= '0' && char <= '9';
    if (!isLetter && !isDigit && char !== '_' && char !== '.') return false;
  }
  return true;
}

export const registerBorrowerSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(30)
    .refine(isValidUsername, 'Username may only contain letters, digits, underscores and dots.'),
  firstName: z.string().min(1).max(60),
  lastName: z.string().min(1).max(60),
  email: z.email(),
  phone: z.string().min(7).max(20),
  password: z.string().min(8).max(128),
});

export const borrowerLoginSchema = z.object({
  identifier: z.string().min(1).max(120),
  password: z.string().min(1).max(128),
});

export const brokerLoginSchema = z.object({
  username: z.string().min(1).max(60),
  password: z.string().min(1).max(128),
});

export const changeBrokerPasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

export type RegisterBorrowerData = z.infer<typeof registerBorrowerSchema>;
export type BorrowerLoginData = z.infer<typeof borrowerLoginSchema>;
export type BrokerLoginData = z.infer<typeof brokerLoginSchema>;
export type ChangeBrokerPasswordData = z.infer<typeof changeBrokerPasswordSchema>;
