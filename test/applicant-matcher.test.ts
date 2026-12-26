import { describe, expect, it } from 'bun:test';

import type { Application } from '../src/generated/prisma/client';
import { findApplicant } from '../src/modules/extract/extractors/applicant-matcher';

function applicants(...names: string[]): Application[] {
  return names.map((name, index) => ({ applicationId: String(index), name }) as Application);
}

function matched(name: string, list: Application[]): string[] {
  return findApplicant(name, list).map((applicant) => applicant.name);
}

describe('findApplicant', () => {
  const case1 = applicants('HARMAN DEEP SINGH SIDHU', 'GURVIR SIDHU');

  it('matches a name written as one word to the same name split in two', () => {
    expect(matched('HARMANDEEP SIDHU', case1)).toEqual(['HARMAN DEEP SINGH SIDHU']);
    expect(matched('Harmandeep S. Sidhu', case1)).toEqual(['HARMAN DEEP SINGH SIDHU']);
    expect(matched('Harmandeep Singh Sidhu', case1)).toEqual(['HARMAN DEEP SINGH SIDHU']);
  });

  it('matches a name split in two to the same name written as one word', () => {
    expect(matched('Harman Deep Sidhu', applicants('Harmandeep Singh Sidhu'))).toEqual([
      'Harmandeep Singh Sidhu',
    ]);
  });

  it('keeps other people apart', () => {
    expect(matched('Gurvir Sidhu', case1)).toEqual(['GURVIR SIDHU']);
    expect(matched('Sarbjit Sidhu', case1)).toEqual([]);
  });

  it('joins whole words only', () => {
    expect(matched('Jo Smith', applicants('John Smith'))).toEqual([]);
  });

  it('still matches exactly, then on the first and last word', () => {
    expect(matched('john smith', applicants('John Smith'))).toEqual(['John Smith']);
    expect(matched('John A. Smith', applicants('John Smith'))).toEqual(['John Smith']);
  });
});
