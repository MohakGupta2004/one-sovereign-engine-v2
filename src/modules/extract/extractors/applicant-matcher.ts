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

const MIN_SUBSET_WORDS = 2;

// True when every target word appears in nameWords, in the same order.
function isWordSubsequence(targetWords: string[], nameWords: string[]): boolean {
  let targetIndex = 0;
  for (const word of nameWords) {
    if (targetIndex < targetWords.length && word === targetWords[targetIndex]) targetIndex += 1;
  }
  return targetIndex === targetWords.length;
}

// A name's first (or last) word, and that word joined to the next (or previous) one when the name
// has words to spare: "harman deep singh sidhu" gives "harman" and "harmandeep".
function edgeForms(words: string[], side: 'first' | 'last'): string[] {
  const [one, two] =
    side === 'first' ? [words[0], words[1]] : [words[words.length - 1], words[words.length - 2]];
  if (words.length < 3) return [one];
  return [one, side === 'first' ? one + two : two + one];
}

// The same first and last names when one side writes a name as two words and the other as one, as
// a hand-written "Harman Deep" against a typed "Harmandeep". Whole words only: "jo" is not "john".
function sameJoinedEdges(a: string[], b: string[]): boolean {
  const shared = (side: 'first' | 'last') => {
    const other = edgeForms(b, side);
    return edgeForms(a, side).some((form) => other.includes(form));
  };
  return shared('first') && shared('last');
}

// All applicants matching a name: exact, else same first and last word, else the same with a name
// split or joined, else shortened name (first word and ordered subset).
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
  if (partial.length > 0) return partial;

  const targetList = target.split(' ');
  if (targetList.length >= MIN_SUBSET_WORDS) {
    const joined: Application[] = [];
    for (const applicant of applicants) {
      const nameList = normalizeName(applicant.name).split(' ');
      if (nameList.length >= MIN_SUBSET_WORDS && sameJoinedEdges(targetList, nameList))
        joined.push(applicant);
    }
    if (joined.length > 0) return joined;
  }

  if (targetList.length < MIN_SUBSET_WORDS) return [];

  const shortened: Application[] = [];
  for (const applicant of applicants) {
    const nameList = normalizeName(applicant.name).split(' ');
    if (nameList[0] !== targetList[0]) continue;
    if (isWordSubsequence(targetList, nameList)) shortened.push(applicant);
  }
  return shortened;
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
