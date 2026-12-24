import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, rgb } from 'pdf-lib';

import type { ConsentForm } from './consent-form';
import type { ConsentEvidence } from './consent-record';

/*
 * The signed consent as a PDF: the form with every statement ticked, the signature, and a signing
 * record with the fingerprints that tie this copy to the server's record. The borrower downloads
 * it and the broker opens it from the case, so both hold the same evidence.
 */

const PAGE_WIDTH = 612; // US Letter, as used in Canada
const PAGE_HEIGHT = 792;
const MARGIN = 48;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_SPACE = 28;

const INK = rgb(0.05, 0.05, 0.05);
const MUTED = rgb(0.46, 0.46, 0.46);
const LINE = rgb(0.88, 0.88, 0.88);

// The standard PDF fonts only have Latin-1 letters: others lose their accents or become "?".
// The database record keeps the original text either way.
const KEPT = new Set(['‘', '’', '“', '”', '–', '—', '•', '…', '€']);
function printable(text: string) {
  let result = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || KEPT.has(char)) {
      result += char;
      continue;
    }
    const plain = char.normalize('NFKD').replace(/\p{M}/gu, '');
    const plainCode = plain.codePointAt(0) ?? 0;
    result += plain.length === 1 && plainCode >= 0x20 && plainCode <= 0xff ? plain : '?';
  }
  return result;
}

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  for (const paragraph of printable(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const next = line ? line + ' ' + word : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      // A word wider than the line (a long hash or user agent) is cut where it no longer fits.
      let piece = '';
      for (const char of word) {
        if (font.widthOfTextAtSize(piece + char, size) > width) {
          lines.push(piece);
          piece = '';
        }
        piece += char;
      }
      line = piece;
    }
    lines.push(line);
  }
  return lines;
}

export function formatSignedAt(signedAt: string, timeZone: string | null) {
  const date = new Date(signedAt);
  const zone = timeZone ?? 'UTC';
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    dateStyle: 'long',
    timeStyle: 'long',
  }).format(date);
  return { local: text + (timeZone ? ` (${timeZone})` : ''), utc: date.toISOString() };
}

const METHOD_LABELS = {
  DRAWN: 'Drawn on screen by the signer',
  TYPED: 'Typed by the signer and shown in a script font',
} as const;

export type ConsentPdfInput = {
  form: ConsentForm;
  evidence: ConsentEvidence;
  recordSha256: string;
  signaturePng: Uint8Array;
};

export async function buildConsentPdf(input: ConsentPdfInput) {
  const { form, evidence, recordSha256 } = input;
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const signature = await pdf.embedPng(input.signaturePng);
  const signedAt = new Date(evidence.signedAt);

  pdf.setTitle(printable(form.title));
  pdf.setAuthor('OneSovereign');
  pdf.setSubject(printable(`Signed consent ${evidence.consentId} for ${evidence.caseName}`));
  pdf.setKeywords([evidence.consentId, recordSha256]);
  pdf.setCreator('OneSovereign');
  pdf.setProducer('OneSovereign');
  pdf.setCreationDate(signedAt);
  pdf.setModificationDate(signedAt);

  let page: PDFPage = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  function room(height: number) {
    if (y - height >= MARGIN + FOOTER_SPACE) return;
    page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = PAGE_HEIGHT - MARGIN;
  }

  function text(
    value: string,
    options: {
      font?: PDFFont;
      size?: number;
      color?: typeof INK;
      x?: number;
      width?: number;
      gap?: number;
    },
  ) {
    const font = options.font ?? regular;
    const size = options.size ?? 10;
    const x = options.x ?? MARGIN;
    const width = options.width ?? CONTENT_WIDTH - (x - MARGIN);
    const leading = size * 1.4;
    for (const line of wrap(value, font, size, width)) {
      room(leading);
      y -= leading;
      page.drawText(line, { x, y: y + size * 0.3, size, font, color: options.color ?? INK });
    }
    y -= options.gap ?? 0;
  }

  function rule(gapAbove: number, gapBelow: number) {
    room(gapAbove + gapBelow);
    y -= gapAbove;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_WIDTH - MARGIN, y },
      thickness: 0.6,
      color: LINE,
    });
    y -= gapBelow;
  }

  // A ticked box beside a statement's title and text.
  function tickedStatement(title: string, body: string) {
    const titleLines = wrap(title, bold, 10.5, CONTENT_WIDTH - 24);
    room(titleLines.length * 15 + 14);
    const top = y;
    page.drawRectangle({
      x: MARGIN,
      y: top - 15,
      width: 11,
      height: 11,
      borderColor: INK,
      borderWidth: 0.9,
      color: INK,
    });
    page.drawLine({
      start: { x: MARGIN + 2.4, y: top - 9.6 },
      end: { x: MARGIN + 4.8, y: top - 12.2 },
      thickness: 1.4,
      color: rgb(1, 1, 1),
    });
    page.drawLine({
      start: { x: MARGIN + 4.8, y: top - 12.2 },
      end: { x: MARGIN + 8.8, y: top - 6.6 },
      thickness: 1.4,
      color: rgb(1, 1, 1),
    });
    text(title, { font: bold, size: 10.5, x: MARGIN + 22 });
    text(body, { size: 10, x: MARGIN + 22, gap: 7 });
  }

  // Header
  page.drawText('OneSovereign', { x: MARGIN, y: y - 10, size: 11, font: bold, color: INK });
  const idLabel = 'Consent ID ' + evidence.consentId;
  page.drawText(idLabel, {
    x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(idLabel, 8),
    y: y - 9,
    size: 8,
    font: regular,
    color: MUTED,
  });
  y -= 26;

  text(form.title, { font: bold, size: 16, gap: 2 });
  text(`For ${evidence.caseName} · Form version ${form.version}`, {
    size: 9.5,
    color: MUTED,
    gap: 12,
  });
  text(form.intro, { size: 10, gap: 6 });
  rule(2, 10);

  for (const statement of form.statements) tickedStatement(statement.title, statement.text);
  tickedStatement(form.electronicSignature.title, form.electronicSignature.text);

  for (const note of form.notes) text('• ' + note, { size: 9, color: MUTED, gap: 3 });

  // Signature block
  const scale = Math.min(240 / signature.width, 80 / signature.height, 1);
  const drawn = { width: signature.width * scale, height: signature.height * scale };
  // Kept on one page with the statements above when it fits, so the signature sits under its text.
  room(drawn.height + 66);
  y -= 14;
  text('Signature', { size: 9, color: MUTED, gap: 4 });
  page.drawImage(signature, {
    x: MARGIN,
    y: y - drawn.height,
    width: drawn.width,
    height: drawn.height,
  });
  y -= drawn.height + 4;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + 280, y },
    thickness: 0.8,
    color: INK,
  });
  y -= 2;
  const when = formatSignedAt(evidence.signedAt, evidence.timeZone);
  text(evidence.signerName, { font: bold, size: 10.5 });
  text(`Signed electronically on ${when.local}`, { size: 9, color: MUTED });

  // Signing record: the heading stays with its first rows.
  room(150);
  y -= 22;
  text('Signing record', { font: bold, size: 12, gap: 2 });
  text(
    'These details tie this copy to the record OneSovereign keeps. Any change to the record, the signature or this form changes the fingerprints.',
    {
      size: 8.5,
      color: MUTED,
      gap: 6,
    },
  );

  const titles = new Map<string, string>();
  for (const statement of [...form.statements, form.electronicSignature])
    titles.set(statement.id, statement.title);
  const rows: [string, string][] = [
    ['Consent ID', evidence.consentId],
    ['Case', `${evidence.caseName} (${evidence.caseId})`],
    ['Form version', evidence.formVersion],
    ['Form fingerprint', evidence.formSha256],
    ['Agreed to', evidence.acceptedStatements.map((id) => titles.get(id) ?? id).join('; ')],
    ['Name typed', evidence.signerName],
    [
      'Signed in as',
      `${evidence.accountName} · ${evidence.accountEmail} · ${evidence.accountPhone}`,
    ],
    [
      'Email check',
      evidence.emailCheck
        ? `Code sent to ${evidence.emailCheck.sentTo} at ${evidence.emailCheck.sentAt} (UTC) and entered to sign. Email ID ${evidence.emailCheck.messageId}`
        : 'None: signed before emailed codes were asked for',
    ],
    ['Borrower ID', evidence.borrowerId],
    ['Signature', METHOD_LABELS[evidence.signatureMethod]],
    ['Signature fingerprint', evidence.signatureSha256],
    ['Signed at (UTC)', when.utc],
    ["Signer's time zone", evidence.timeZone ?? 'Not given'],
    ['IP address', evidence.ipAddress ?? 'Not recorded'],
    ['Device', evidence.userAgent ?? 'Not recorded'],
    ['Record fingerprint', recordSha256],
  ];
  const labelWidth = 118;
  for (const [label, value] of rows) {
    const lines = wrap(value, regular, 8.5, CONTENT_WIDTH - labelWidth);
    room(lines.length * 12 + 6);
    y -= 3;
    page.drawText(printable(label), { x: MARGIN, y: y - 9, size: 8.5, font: bold, color: MUTED });
    for (const line of lines) {
      y -= 12;
      page.drawText(line, {
        x: MARGIN + labelWidth,
        y: y + 3,
        size: 8.5,
        font: regular,
        color: INK,
      });
    }
    y -= 3;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_WIDTH - MARGIN, y },
      thickness: 0.4,
      color: LINE,
    });
  }
  text(
    'Fingerprints are SHA-256. The record fingerprint covers every row above except itself. OneSovereign also seals the record and this file with a key only its server holds.',
    {
      size: 8,
      color: MUTED,
    },
  );

  // Footer on every page
  const pages = pdf.getPages();
  pages.forEach((each, index) => {
    // The record fingerprint on every page ties the pages to each other and to the record.
    const footer = `Consent ${evidence.consentId} · Record ${recordSha256} · Page ${index + 1} of ${pages.length}`;
    each.drawText(footer, { x: MARGIN, y: MARGIN - 18, size: 7.5, font: regular, color: MUTED });
  });

  return pdf.save();
}
