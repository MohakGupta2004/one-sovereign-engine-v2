import { createHash } from 'node:crypto';

/*
 * The consent form, word for word. The borrower page shows this text as the server sends it, and
 * every signature stores the version, the full text and its SHA-256, so it is always possible to
 * show exactly what a borrower agreed to.
 *
 * Placeholder wording: the legal team must review it before real borrowers sign. Never edit a
 * published version in place: copy it, change the copy, give it a new version and make it current.
 * A signature made on an older version then still points at the text it was made on.
 */

export type ConsentStatement = { id: string; title: string; text: string };

export type ConsentForm = {
  version: string;
  title: string;
  intro: string;
  // Each one is ticked on its own; all of them are required.
  statements: ConsentStatement[];
  // The agreement to sign electronically, ticked beside the signature.
  electronicSignature: ConsentStatement;
  // Read, not ticked.
  notes: string[];
};

const FORM_2026_12_24: ConsentForm = {
  version: '2026-12-24',
  title: 'Consent to collect, use and share your personal information',
  intro:
    'OneSovereign and your mortgage broker need your permission to work on your mortgage. Read each statement and tick it to agree.',
  statements: [
    {
      id: 'collect_and_use',
      title: 'Collect and use my information',
      text: 'I allow OneSovereign and my mortgage broker to collect, use and store the personal information and documents I give them, such as my identity, income, assets, debts and details of the property, to assess and arrange this mortgage.',
    },
    {
      id: 'credit_report',
      title: 'Check my credit',
      text: 'I allow OneSovereign to get my credit report from a credit bureau, such as Equifax or TransUnion, while this application is open. I understand the bureau may record this check on my credit file.',
    },
    {
      id: 'share_to_arrange',
      title: 'Share it to arrange the mortgage',
      text: 'I allow OneSovereign to share my information with the lenders, mortgage insurers, appraisers and lawyers who need it to assess, approve, insure or fund this mortgage, and allow them to share their decisions about it with OneSovereign.',
    },
    {
      id: 'true_and_complete',
      title: 'My information is true',
      text: 'I confirm that the information and documents I give are true and complete to the best of my knowledge, and I will tell my broker if anything changes before the mortgage funds.',
    },
  ],
  electronicSignature: {
    id: 'electronic_signature',
    title: 'Sign electronically',
    text: 'I agree to sign this consent electronically. My electronic signature has the same effect as my handwritten signature.',
  },
  notes: [
    'You can withdraw this consent at any time by contacting your broker. Withdrawing does not undo what was already done with your consent, and we may then be unable to continue with your application.',
    'We keep your information only as long as we need it for this mortgage and as the law requires.',
    'When you sign, we record your name, your signature, the time, and the IP address and device you sign from, so that this consent can be checked later.',
  ],
};

// The version borrowers sign now.
export const CURRENT_FORM = FORM_2026_12_24;

// Every statement that must be ticked, the electronic signature agreement included.
export function requiredStatementIds(form: ConsentForm) {
  return [...form.statements.map((statement) => statement.id), form.electronicSignature.id];
}

// JSON with object keys sorted, so the same data always gives the same bytes and the same hash.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return (
    '{' +
    entries.map(([key, item]) => JSON.stringify(key) + ':' + canonicalJson(item)).join(',') +
    '}'
  );
}

export function sha256(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex');
}

export function formSha256(form: ConsentForm) {
  return sha256(canonicalJson(form));
}
