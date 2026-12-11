import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import type { PDFPageProxy } from 'unpdf/pdfjs';

import { AppError } from '../../../errors/app-error';

export type UploadedDoc = { filename: string; mimeType: string; bytes: Uint8Array };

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
async function getPageText(page: PDFPageProxy): Promise<string> {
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

// Every page of a PDF as a PNG. Used when the text layer can't be trusted.
export async function renderPdfPagesToPng(bytes: Uint8Array): Promise<Uint8Array[]> {
  // pdf.js takes ownership of the bytes, so give it a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));

  const images: Uint8Array[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const image = await renderPageAsImage(pdf, pageNumber, {
      scale: RENDER_SCALE,
      canvasImport: () => import('@napi-rs/canvas'),
    });
    images.push(image);
  }
  return images;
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
