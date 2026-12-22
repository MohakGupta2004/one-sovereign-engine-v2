import { Prisma } from '../../src/generated/prisma/client';

// What Prisma's update does: undefined is left alone, and Decimal columns turn numbers into Decimals.
export function applyUpdate(row: object, data: object, decimalKeys: string[]) {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (decimalKeys.includes(key) && value !== null) {
      target[key] = new Prisma.Decimal(value);
    } else {
      target[key] = value;
    }
  }
}
