import type { OutgoingEmail } from '../../mail/mailer';
import type { IntakeRow } from './intake.repository';

// The link the broker emails: the consent page, which leads on to the documents page.
export function consentLink(borrowerAppUrl: string, caseId: string) {
  return borrowerAppUrl + '/cases/' + encodeURIComponent(caseId) + '/consent';
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function placeOf(intake: IntakeRow) {
  return [intake.propertyCity, intake.propertyProvince].filter(Boolean).join(', ');
}

// "the home you are buying in Burnaby, BC", or a plain fallback when the place or type is missing.
function whatItIsFor(intake: IntakeRow) {
  const place = placeOf(intake);
  if (intake.transactionType === 'purchase') {
    return place ? 'the home you are buying in ' + place : 'the home you are buying';
  }
  if (intake.transactionType === 'refinance') {
    return place ? 'refinancing your home in ' + place : 'refinancing your home';
  }
  return 'your mortgage request';
}

// The file tile's title: what the file is for.
function fileTitle(intake: IntakeRow) {
  if (intake.transactionType === 'purchase') return 'Home purchase';
  if (intake.transactionType === 'refinance') return 'Refinance';
  return 'Mortgage request';
}

/*
 * The borrower site's own tokens (one-sovereign-borrowe-interface/app/globals.css), written as the
 * hex they give on white, since some mail clients drop rgba(). The look follows the site and its
 * Notion-derived guide: one white sheet, hairlines instead of boxes, a 500-weight headline, grey
 * text, and the black pill button as the only strong colour.
 */
const INK = '#0d0d0d'; // --color-ink, rgba(0,0,0,.95)
const INK_2 = '#333333'; // --color-ink-2, rgba(0,0,0,.8)
const MUTED = '#757575'; // --color-muted, rgba(0,0,0,.54)
const LINE = '#e6e6e6'; // --color-line, rgba(0,0,0,.1)
const WARM = '#f6f5f4'; // --color-warm
const GREEN = '#056647'; // --color-deep-green, only for the "File open" dot
// Geist where the mail client loads web fonts (Apple Mail does), the system font everywhere else.
const FONT =
  "Geist,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Helvetica,Arial,sans-serif";

// The sheet takes 80% of the reading pane, up to this width. Text inside stays in columns, so
// lines keep a readable length however wide the pane is.
const SHEET_MAX = 1040;

/*
 * Two cells side by side on a wide screen. On a phone the media query in the head stacks them
 * (class "col"), and "col-next" swaps the gap beside the second cell for one above it.
 */
function columns(left: string, right: string, leftPercent: number, gap: number, valign = 'top') {
  const rightPercent = 100 - leftPercent;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td class="col" valign="${valign}" width="${leftPercent}%" style="width:${leftPercent}%;">${left}</td>
            <td class="col col-next" valign="${valign}" width="${rightPercent}%" style="width:${rightPercent}%;padding-left:${gap}px;">${right}</td>
          </tr>
        </table>`;
}

type Step = { title: string; detail: string };

// A step reads like the site's feature rows: title and text at one size, told apart by weight and grey.
function stepBlock(step: Step, index: number) {
  return `
            <div style="width:28px;height:28px;border-radius:14px;background:${WARM};color:${INK};font-family:${FONT};font-size:13px;font-weight:500;line-height:28px;text-align:center;">${index + 1}</div>
            <p style="margin:16px 0 0 0;font-family:${FONT};font-size:16px;line-height:24px;font-weight:500;color:${INK};">${escapeHtml(step.title)}</p>
            <p style="margin:4px 0 0 0;font-family:${FONT};font-size:16px;line-height:24px;color:${MUTED};">${escapeHtml(step.detail)}</p>`;
}

// "Approved" on the broker's side means a case was opened, not that the mortgage was approved,
// so the email only says the file is open and what the borrower does next.
export function buildConsentEmail(intake: IntakeRow, to: string, link: string): OutgoingEmail {
  const firstName = intake.borrower.firstName.trim();
  const greeting = firstName ? 'Hi ' + firstName + ',' : 'Hello,';
  const subject = 'Your mortgage file is open: sign the consent and upload documents';
  const preheader = 'Two steps from you: sign the consent form, then upload your documents.';
  const headline = 'Your mortgage file is open';
  const intro = `Thanks for telling us about ${whatItIsFor(intake)}. We have opened a file for it. Once you finish the two steps below, we can start the review.`;
  const place = placeOf(intake);
  const steps: Step[] = [
    {
      title: 'Sign the consent form',
      detail: 'It lets us use your documents and a credit report to assess your application.',
    },
    {
      title: 'Upload your documents',
      detail:
        'After you sign, the same page takes you to the list we need. You can come back to add more.',
    },
  ];
  const button = 'Sign the consent form';
  const signIn = `Sign in with ${to}, the account you used to chat with us.`;
  const fallback = 'If the button does not work, paste this link into your browser:';
  const why =
    'You are receiving this because you asked about a mortgage with OneSovereign. If that was not you, you can ignore this email.';
  const noReply =
    'This is an automated message, so replies are not read. To reach your broker, use Contact broker on the page.';

  const text = [
    greeting,
    '',
    headline + '.',
    '',
    intro,
    '',
    ...steps.map((step, index) => `${index + 1}. ${step.title}: ${step.detail}`),
    '',
    'Start here:',
    link,
    '',
    signIn,
    '',
    'The OneSovereign team',
    '',
    '---',
    why,
    noReply,
  ].join('\n');

  const safeLink = escapeHtml(link);
  const placeLine = place
    ? `<p style="margin:2px 0 0 0;font-size:14px;line-height:20px;color:${MUTED};">${escapeHtml(place)}</p>`
    : '';
  // Gmail shows the first text of the body as the preview; the spacer keeps the body out of it.
  const spacer = '&#8204;&nbsp;'.repeat(60);

  const introBlock = `
            <p style="margin:0;font-family:${FONT};font-size:17px;line-height:28px;color:${INK};">${escapeHtml(greeting)}</p>
            <p style="margin:8px 0 0 0;font-family:${FONT};font-size:17px;line-height:28px;color:${INK_2};">${escapeHtml(intro)}</p>`;

  const fileTile = `
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${WARM}" style="background:${WARM};border-radius:16px;">
              <tr>
                <td style="padding:24px;font-family:${FONT};">
                  <p style="margin:0;font-size:12px;line-height:16px;font-weight:500;color:${MUTED};">Your file</p>
                  <p style="margin:8px 0 0 0;font-size:18px;line-height:24px;font-weight:500;color:${INK};">${escapeHtml(fileTitle(intake))}</p>
                  ${placeLine}
                  <p style="margin:16px 0 0 0;font-size:12px;line-height:16px;"><span style="display:inline-block;padding:4px 10px;border-radius:9999px;background:#ffffff;border:1px solid ${LINE};color:${INK_2};font-weight:500;"><span style="display:inline-block;width:6px;height:6px;border-radius:3px;background:${GREEN};vertical-align:1px;margin-right:6px;"></span>File open</span></p>
                </td>
              </tr>
            </table>`;

  const ctaButton = `
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td bgcolor="#000000" style="background:#000000;border-radius:9999px;">
                  <a href="${safeLink}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;border-radius:9999px;white-space:nowrap;">${escapeHtml(button)}&nbsp;&nbsp;&rarr;</a>
                </td>
              </tr>
            </table>`;

  const signInNote = `<p style="margin:0;font-family:${FONT};font-size:14px;line-height:20px;color:${MUTED};">${escapeHtml(signIn)}</p>`;

  const fallbackBlock = `
            <p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};">${escapeHtml(fallback)}</p>
            <p style="margin:4px 0 0 0;font-family:${FONT};font-size:12px;line-height:18px;word-break:break-all;"><a href="${safeLink}" style="color:${INK_2};text-decoration:underline;">${safeLink}</a></p>`;

  const finePrint = `
            <p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};">${escapeHtml(why)}</p>
            <p style="margin:8px 0 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};">${escapeHtml(noReply)}</p>`;

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light" />
    <title>${escapeHtml(subject)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500&display=swap" rel="stylesheet" />
    <style>
      @media (max-width: 720px) {
        .wrap { width: 100% !important; }
        .sheet { padding: 32px 20px 40px 20px !important; }
        .headline { font-size: 32px !important; line-height: 38px !important; }
        .col { display: block !important; width: 100% !important; padding-left: 0 !important; }
        .col-next { padding-top: 28px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#ffffff;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(preheader)}${spacer}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="background:#ffffff;">
      <tr>
        <td align="center" class="sheet" style="padding:56px 0 64px 0;">
          <table role="presentation" class="wrap" width="80%" cellpadding="0" cellspacing="0" border="0" style="width:80%;max-width:${SHEET_MAX}px;">
            <tr>
              <td style="padding:0 0 56px 0;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="width:32px;height:32px;border-radius:9px;background:#000000;color:#ffffff;font-family:${FONT};font-size:14px;font-weight:600;line-height:32px;text-align:center;">O</td>
                    <td style="padding-left:12px;font-family:${FONT};font-size:16px;font-weight:600;letter-spacing:-0.01em;color:${INK};">OneSovereign</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 0 32px 0;font-family:${FONT};">
                <h1 class="headline" style="margin:0;font-size:48px;line-height:52px;font-weight:500;letter-spacing:-0.025em;color:${INK};">${escapeHtml(headline)}</h1>
              </td>
            </tr>
            <tr>
              <td>
        ${columns(introBlock, fileTile, 58, 48)}
              </td>
            </tr>
            <tr>
              <td style="padding:56px 0 0 0;">
                <div style="border-top:1px solid ${LINE};padding-top:32px;">
                  <p style="margin:0 0 24px 0;font-family:${FONT};font-size:14px;line-height:20px;font-weight:500;color:${MUTED};">What we need from you</p>
        ${columns(stepBlock(steps[0], 0), stepBlock(steps[1], 1), 50, 48)}
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:48px 0 0 0;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td class="col" valign="middle">${ctaButton}</td>
                    <td class="col col-next" valign="middle" style="padding-left:24px;">${signInNote}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:48px 0 0 0;font-family:${FONT};">
                <p style="margin:0;font-size:17px;line-height:28px;color:${INK_2};">The OneSovereign team</p>
              </td>
            </tr>
            <tr>
              <td style="padding:56px 0 0 0;">
                <div style="border-top:1px solid ${LINE};padding-top:28px;">
        ${columns(fallbackBlock, finePrint, 50, 48)}
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;

  return { to, subject, html, text };
}
