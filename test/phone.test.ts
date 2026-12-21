import { describe, expect, it } from 'bun:test';

import { normalizePhone } from '../src/modules/auth/phone';

describe('normalizePhone', () => {
  it('accepts a Canadian national number', () => {
    expect(normalizePhone('(604) 555-0188')).toBe('+16045550188');
    expect(normalizePhone('604-555-0188')).toBe('+16045550188');
  });

  it('accepts a number with +1', () => {
    expect(normalizePhone('+1 604 555 0188')).toBe('+16045550188');
  });

  it('rejects a short number', () => {
    expect(normalizePhone('12345')).toBeNull();
  });

  it('rejects letters', () => {
    expect(normalizePhone('abcdefghij')).toBeNull();
  });
});
