import { AppError } from '../../../errors/app-error';
import type { Application } from '../../../generated/prisma/client';

function isNameChar(char: string): boolean {
  if (char >= 'a' && char <= 'z') return true;
  return char >= '0' && char <= '9';
}

function collapseSpaces(value: string): string {
  let result = '';
  let previousWasSpace = false;

  for (const char of value) {
    if (char === ' ') {
      if (!previousWasSpace) result += ' ';
      previousWasSpace = true;
    } else {
      result += char;
      previousWasSpace = false;
    }
  }
  return result;
}

// Lowercase and reduce every run of characters outside a-z/0-9 to one space.
export function normalizeName(name: string): string {
  const lowered = name.toLowerCase().trim();

  let spaced = '';
  for (const char of lowered) {
    if (isNameChar(char)) {
      spaced += char;
    } else {
      spaced += ' ';
    }
  }
  return collapseSpaces(spaced).trim();
}

type FirstAndLastWords = { first: string; last: string };

function firstAndLastWords(normalized: string): FirstAndLastWords | null {
  if (normalized.length === 0) return null;

  const words = normalized.split(' ');
  return { first: words[0], last: words[words.length - 1] };
}

// All applicants matching a name. A full match wins over a first/last word match.
export function findApplicant(name: string, applicants: Application[]): Application[] {
  const target = normalizeName(name);

  const exact: Application[] = [];
  for (const applicant of applicants) {
    if (normalizeName(applicant.name) === target) exact.push(applicant);
  }
  if (exact.length > 0) return exact;

  const targetWords = firstAndLastWords(target);
  if (!targetWords) return [];

  const partial: Application[] = [];
  for (const applicant of applicants) {
    const words = firstAndLastWords(normalizeName(applicant.name));
    if (!words) continue;
    if (words.first === targetWords.first && words.last === targetWords.last) {
      partial.push(applicant);
    }
  }
  return partial;
}

export function containsId(ids: string[], id: string): boolean {
  for (const current of ids) {
    if (current === id) return true;
  }
  return false;
}

// The one applicant that matches `name`, or a 422 the client can act on.
export function matchApplicant(name: string, applicants: Application[]): Application {
  const matches = findApplicant(name, applicants);

  if (matches.length === 0) {
    throw new AppError(422, 'applicant_not_found', `No applicant on this case matches "${name}".`);
  }
  if (matches.length > 1) {
    throw new AppError(422, 'applicant_ambiguous', `More than one applicant matches "${name}".`);
  }
  return matches[0];
}
