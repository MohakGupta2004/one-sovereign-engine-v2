import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy } from 'unpdf';

export type UploadedDoc = { filename: string; mimeType: string; bytes: Uint8Array };

// A page with fewer characters than this is treated as scanned (no text layer).
const MIN_TEXT_LENGTH = 50;

export function isPdf(doc: UploadedDoc): boolean {
  return doc.mimeType === 'application/pdf';
}

export function isImage(doc: UploadedDoc): boolean {
  return doc.mimeType === 'image/png' || doc.mimeType === 'image/jpeg';
}

// Text of page 1 of a PDF. Empty string when the page has no text layer.
export async function getFirstPageText(bytes: Uint8Array): Promise<string> {
  // pdf.js takes ownership of the bytes, so give it a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();

  let text = '';
  for (const item of content.items) {
    if ('str' in item) {
      text += item.str;
      if (item.hasEOL) {
        text += '\n';
      } else {
        text += ' ';
      }
    }
  }

  // Typed values in fillable PDF forms are not part of the page text, so add them too.
  const annotations = await page.getAnnotations();
  for (const annotation of annotations) {
    const value = annotation.fieldValue;
    if (typeof value === 'string' && value.trim().length > 0) {
      text += '\n' + annotation.fieldName + ': ' + value;
    }
  }
  return text.trim();
}

export function hasEnoughText(text: string): boolean {
  return text.length >= MIN_TEXT_LENGTH;
}

// Adds page 1 of a PDF, or the image as a page, to `target`.
export async function addFirstPageToPdf(target: PDFDocument, doc: UploadedDoc): Promise<void> {
  if (isPdf(doc)) {
    const source = await PDFDocument.load(doc.bytes, { ignoreEncryption: true });
    const pages = await target.copyPages(source, [0]);
    target.addPage(pages[0]);
    return;
  }

  if (doc.mimeType === 'image/png') {
    const image = await target.embedPng(doc.bytes);
    const page = target.addPage([image.width, image.height]);
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
    return;
  }

  if (doc.mimeType === 'image/jpeg') {
    const image = await target.embedJpg(doc.bytes);
    const page = target.addPage([image.width, image.height]);
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  }
}
