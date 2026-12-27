import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import type { PDFPageProxy } from 'unpdf/pdfjs';

import { AppError } from '../../../errors/app-error';

export type UploadedDoc = { filename: string; mimeType: string; bytes: Uint8Array };

// OpenAI rejects a request file larger than this.
export const MAX_AI_FILE_BYTES = 50 * 1024 * 1024;

// A page with fewer characters than this is treated as scanned (no text layer).
const MIN_TEXT_LENGTH = 50;
const RENDER_SCALE = 2;

export function unsupportedFile(filename: string) {
  return new AppError(
    400,
    'unsupported_file',
    `Only PDF, PNG and JPEG files are supported: ${filename}`,
  );
}

export function unreadableFile(filename: string) {
  return new AppError(400, 'unreadable_file', `Could not read ${filename}.`);
}

export function isPdf(doc: UploadedDoc): boolean {
  return doc.mimeType === 'application/pdf';
}

export function isImage(doc: UploadedDoc): boolean {
  return doc.mimeType === 'image/png' || doc.mimeType === 'image/jpeg';
}

// Text of one page of a PDF. Empty string when the page has no text layer.
export async function getPageText(page: PDFPageProxy): Promise<string> {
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

// Text of page 1 of a PDF. Empty string when the page has no text layer.
export async function getFirstPageText(bytes: Uint8Array): Promise<string> {
  // pdf.js takes ownership of the bytes, so give it a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const page = await pdf.getPage(1);
  return getPageText(page);
}

// One string per page, index 0 is page 1. Empty string for a page without text.
export async function getAllPagesText(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));

  const texts: string[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    texts.push(await getPageText(page));
  }
  return texts;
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
    await addPngPageToPdf(target, doc.bytes);
    return;
  }

  if (doc.mimeType === 'image/jpeg') {
    const image = await target.embedJpg(doc.bytes);
    const page = target.addPage([image.width, image.height]);
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  }
}

// Copies the given pages (index 0 is page 1) of a PDF into `target`.
export async function addPagesToPdf(
  target: PDFDocument,
  doc: UploadedDoc,
  pageIndexes: number[],
): Promise<void> {
  const source = await PDFDocument.load(doc.bytes, { ignoreEncryption: true });
  const pages = await target.copyPages(source, pageIndexes);
  for (const page of pages) {
    target.addPage(page);
  }
}

// Adds a PNG image as a page of `target`.
export async function addPngPageToPdf(target: PDFDocument, png: Uint8Array): Promise<void> {
  const image = await target.embedPng(png);
  const page = target.addPage([image.width, image.height]);
  page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
}

// The given pages (index 0 is page 1) of a PDF as PNGs, rendered by pdf.js.
export async function renderPdfPagesByIndex(
  bytes: Uint8Array,
  pageIndexes: number[],
): Promise<Uint8Array[]> {
  // pdf.js takes ownership of the bytes, so give it a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));

  const images: Uint8Array[] = [];
  for (const pageIndex of pageIndexes) {
    // pdf.js page numbers start at 1.
    const pageNumber = pageIndex + 1;
    const image = await renderPageAsImage(pdf, pageNumber, {
      scale: RENDER_SCALE,
      canvasImport: () => import('@napi-rs/canvas'),
    });
    images.push(image);
  }
  return images;
}

// Every page of a PDF as a PNG. Used when the text layer can't be trusted.
export async function renderPdfPagesToPng(bytes: Uint8Array): Promise<Uint8Array[]> {
  // pdf.js takes ownership of the bytes, so give it a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));

  const pageIndexes: number[] = [];
  for (let index = 0; index < pdf.numPages; index++) pageIndexes.push(index);
  return renderPdfPagesByIndex(bytes, pageIndexes);
}

// PNG and JPEG uploads as PNG bytes (parseImages only sends PNG).
export async function imageToPng(doc: UploadedDoc): Promise<Uint8Array> {
  if (doc.mimeType === 'image/png') return doc.bytes;

  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(doc.bytes);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return canvas.encode('png');
}
