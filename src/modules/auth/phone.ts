import { parsePhoneNumberFromString } from 'libphonenumber-js';

// Returns the phone in E.164 format (like +16045550188), or null when it is not a valid number.
export function normalizePhone(value: string): string | null {
  const phone = parsePhoneNumberFromString(value.trim(), 'CA');
  if (phone && phone.isValid()) return phone.number;
  return null;
}
