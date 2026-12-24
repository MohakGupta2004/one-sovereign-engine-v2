import {
  FONT,
  INK,
  INK_2,
  LINE,
  MUTED,
  WARM,
  emailSheet,
  escapeHtml,
} from '../../mail/email-style';
import type { OutgoingEmail } from '../../mail/mailer';

/*
 * The two emails of signing: the one-time code that proves the signer can read the account's
 * inbox, and the signed PDF sent there afterwards. That copy is also the borrower's notice: if
 * someone else signed in their name, it reaches the real owner of the address.
 */

function greeting(firstName: string) {
  const name = firstName.trim();
  return name ? `Hi ${name},` : 'Hello,';
}

function paragraph(text: string, options: { color?: string; size?: number; top?: number } = {}) {
  const size = options.size ?? 17;
  const lineHeight = size >= 17 ? 28 : 20;
  return `                <p style="margin:${options.top ?? 0}px 0 0 0;font-family:${FONT};font-size:${size}px;line-height:${lineHeight}px;color:${options.color ?? INK_2};">${escapeHtml(text)}</p>`;
}

function finePrint(lines: string[]) {
  return `                <div style="margin-top:48px;border-top:1px solid ${LINE};padding-top:24px;">
${lines.map((line, index) => paragraph(line, { color: MUTED, size: 12, top: index === 0 ? 0 : 8 })).join('\n')}
                </div>`;
}

const NO_REPLY =
  'This is an automated message, so replies are not read. To reach your broker, use Contact broker on your consent page.';

export function buildCodeEmail(input: {
  to: string;
  firstName: string;
  code: string;
  minutes: number;
}): OutgoingEmail {
  const subject = `${input.code} is your code to sign the consent form`;
  const headline = 'Your code to sign';
  const intro = `Enter this code on the consent page to sign. It works once and expires in ${input.minutes} minutes.`;
  const warning =
    'If you did not ask for this code, someone may be trying to sign in your name. Do not share the code, and tell your mortgage broker.';

  const text = [
    greeting(input.firstName),
    '',
    intro,
    '',
    input.code,
    '',
    warning,
    '',
    'The OneSovereign team',
    '',
    '---',
    NO_REPLY,
  ].join('\n');

  const codeTile = `
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" bgcolor="${WARM}" style="margin-top:28px;background:${WARM};border-radius:16px;">
                  <tr>
                    <td style="padding:20px 28px;font-family:${FONT};font-size:36px;line-height:40px;font-weight:500;letter-spacing:0.18em;color:${INK};">${escapeHtml(input.code)}</td>
                  </tr>
                </table>`;

  const body = [
    paragraph(greeting(input.firstName), { color: INK }),
    paragraph(intro, { top: 8 }),
    codeTile,
    paragraph(warning, { color: MUTED, size: 14, top: 28 }),
    paragraph('The OneSovereign team', { top: 40 }),
    finePrint([NO_REPLY]),
  ].join('\n');

  return {
    to: input.to,
    subject,
    html: emailSheet({
      subject,
      preheader: `${input.code}: expires in ${input.minutes} minutes.`,
      headline,
      body,
    }),
    text,
  };
}

export function buildSignedCopyEmail(input: {
  to: string;
  firstName: string;
  caseName: string;
  signerName: string;
  // "December 24, 2026 at 12:18:58 p.m. GMT+5:30 (Asia/Calcutta)", as on the PDF.
  signedAtLocal: string;
  consentId: string;
  recordSha256: string;
  pdf: Uint8Array;
  filename: string;
}): OutgoingEmail {
  const subject = 'Your signed consent form';
  const headline = 'You signed the consent form';
  const intro = `Here is a copy of the consent form you signed for ${input.caseName}. Keep it for your records.`;
  const warning =
    'If you did not sign this, tell your mortgage broker right away: someone may have used your account.';
  const facts: [string, string][] = [
    ['Signed by', input.signerName],
    ['Signed on', input.signedAtLocal],
    ['Consent ID', input.consentId],
    ['Record fingerprint', input.recordSha256],
  ];

  const text = [
    greeting(input.firstName),
    '',
    intro,
    '',
    ...facts.map(([label, value]) => `${label}: ${value}`),
    '',
    'The signed PDF is attached.',
    '',
    warning,
    '',
    'The OneSovereign team',
    '',
    '---',
    NO_REPLY,
  ].join('\n');

  const rows = facts
    .map(
      ([label, value], index) => `
                    <tr>
                      <td valign="top" style="padding:${index === 0 ? 0 : 10}px 16px 0 0;font-family:${FONT};font-size:13px;line-height:18px;color:${MUTED};white-space:nowrap;">${escapeHtml(label)}</td>
                      <td valign="top" style="padding:${index === 0 ? 0 : 10}px 0 0 0;font-family:${FONT};font-size:13px;line-height:18px;color:${INK};word-break:break-all;">${escapeHtml(value)}</td>
                    </tr>`,
    )
    .join('');
  const factsTile = `
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${WARM}" style="margin-top:28px;background:${WARM};border-radius:16px;">
                  <tr>
                    <td style="padding:20px 24px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}
                      </table>
                    </td>
                  </tr>
                </table>`;

  const body = [
    paragraph(greeting(input.firstName), { color: INK }),
    paragraph(intro, { top: 8 }),
    factsTile,
    paragraph('The signed PDF is attached to this email.', { color: MUTED, size: 14, top: 20 }),
    paragraph(warning, { color: MUTED, size: 14, top: 8 }),
    paragraph('The OneSovereign team', { top: 40 }),
    finePrint([NO_REPLY]),
  ].join('\n');

  return {
    to: input.to,
    subject,
    html: emailSheet({ subject, preheader: `Signed on ${input.signedAtLocal}.`, headline, body }),
    text,
    attachments: [{ filename: input.filename, content: input.pdf }],
  };
}
