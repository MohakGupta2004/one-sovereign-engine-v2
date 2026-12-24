/*
 * The borrower site's own tokens (one-sovereign-borrowe-interface/app/globals.css), written as the
 * hex they give on white, since some mail clients drop rgba(). The look follows the site and its
 * Notion-derived guide: one white sheet, hairlines instead of boxes, a 500-weight headline, grey
 * text, and the black pill button as the only strong colour.
 */
export const INK = '#0d0d0d'; // --color-ink, rgba(0,0,0,.95)
export const INK_2 = '#333333'; // --color-ink-2, rgba(0,0,0,.8)
export const MUTED = '#757575'; // --color-muted, rgba(0,0,0,.54)
export const LINE = '#e6e6e6'; // --color-line, rgba(0,0,0,.1)
export const WARM = '#f6f5f4'; // --color-warm
export const GREEN = '#056647'; // --color-deep-green, only for status dots
// Geist where the mail client loads web fonts (Apple Mail does), the system font everywhere else.
export const FONT =
  "Geist,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Helvetica,Arial,sans-serif";

export function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/*
 * A short email on the site's white sheet: the wordmark, a headline, then the body, which the
 * caller writes with the tokens above. Narrower than the consent-link email, since these are
 * a few lines each.
 */
export function emailSheet(options: {
  subject: string;
  preheader: string;
  headline: string;
  body: string;
}) {
  // Gmail shows the first text of the body as the preview; the spacer keeps the body out of it.
  const spacer = '&#8204;&nbsp;'.repeat(60);
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light" />
    <title>${escapeHtml(options.subject)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500&display=swap" rel="stylesheet" />
    <style>
      @media (max-width: 720px) {
        .wrap { width: 100% !important; }
        .sheet { padding: 32px 20px 40px 20px !important; }
        .headline { font-size: 30px !important; line-height: 36px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#ffffff;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(options.preheader)}${spacer}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="background:#ffffff;">
      <tr>
        <td align="center" class="sheet" style="padding:56px 0 64px 0;">
          <table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
            <tr>
              <td style="padding:0 0 48px 0;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="width:32px;height:32px;border-radius:9px;background:#000000;color:#ffffff;font-family:${FONT};font-size:14px;font-weight:600;line-height:32px;text-align:center;">O</td>
                    <td style="padding-left:12px;font-family:${FONT};font-size:16px;font-weight:600;letter-spacing:-0.01em;color:${INK};">OneSovereign</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 0 24px 0;font-family:${FONT};">
                <h1 class="headline" style="margin:0;font-size:36px;line-height:42px;font-weight:500;letter-spacing:-0.02em;color:${INK};">${escapeHtml(options.headline)}</h1>
              </td>
            </tr>
            <tr>
              <td style="font-family:${FONT};">
${options.body}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;
}
