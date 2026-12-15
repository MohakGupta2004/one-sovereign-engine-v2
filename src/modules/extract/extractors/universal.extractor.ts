import { PDFDocument } from 'pdf-lib';

import type { AiClient } from '../../../ai/openai-client';
import { AppError } from '../../../errors/app-error';
import type { Case } from '../../../generated/prisma/client';
import { caseNotFound } from '../extract.errors';
import type { ExtractRepository } from '../extract.repository';
import {
  MAX_AI_FILE_BYTES,
  type UploadedDoc,
  addFirstPageToPdf,
  addPagesToPdf,
  addPngPageToPdf,
  getAllPagesText,
  hasEnoughText,
  isImage,
  isPdf,
  renderPdfPagesByIndex,
  unreadableFile,
  unsupportedFile,
} from './base.extractor';

type ReadDocumentResult = { texts: string[]; pageLabels: string[] };

// The three checks every extractor does before it starts: the case, the files and the AI client.
export async function requireCaseDocsAndAi(
  repository: ExtractRepository,
  caseId: string,
  docs: UploadedDoc[],
  ai: AiClient | null,
): Promise<{ caseRow: Case; ai: AiClient }> {
  const caseRow = await repository.findCase(caseId);
  if (!caseRow) throw caseNotFound();

  if (docs.length === 0) {
    throw new AppError(400, 'no_files', 'No files were uploaded.');
  }

  if (!ai) {
    throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');
  }

  return { caseRow, ai };
}

// One request can only carry a file up to the OpenAI limit.
export function checkAiFileSize(pdfBytes: Uint8Array): void {
  if (pdfBytes.length > MAX_AI_FILE_BYTES) {
    throw new AppError(
      413,
      'files_too_large',
      'The documents are too large to analyse in one request. Upload fewer or smaller files.',
    );
  }
}

// Copies the given pages of a PDF into `merged`, or renders them when pdf-lib can't read the PDF.
export async function addPagesOrRender(
  merged: PDFDocument,
  doc: UploadedDoc,
  pageIndexes: number[],
): Promise<void> {
  try {
    await addPagesToPdf(merged, doc, pageIndexes);
  } catch {
    // pdf-lib can't parse some PDFs that pdf.js reads; send rendered pages instead.
    const images = await renderPdfPagesByIndex(doc.bytes, pageIndexes);
    for (const image of images) {
      await addPngPageToPdf(merged, image);
    }
  }
}

// Puts the selected pages of every document into one PDF, plus their labels and text layers.
export async function readSelectedPages(
  docs: UploadedDoc[],
  selectPages: (pageTexts: string[]) => number[],
): Promise<{ texts: string[]; pageLabels: string[]; pdfBytes: Uint8Array }> {
  const texts: string[] = [];
  const pageLabels: string[] = [];
  const merged = await PDFDocument.create();

  for (let index = 0; index < docs.length; index++) {
    const docNumber = index + 1;
    const result = await readDocument(merged, docs[index], docNumber, selectPages);
    for (const text of result.texts) texts.push(text);
    for (const label of result.pageLabels) pageLabels.push(label);
  }

  const pdfBytes = await merged.save();
  checkAiFileSize(pdfBytes);
  return { texts, pageLabels, pdfBytes };
}

// Adds one document to `merged` and returns the text and labels of the pages it added.
async function readDocument(
  merged: PDFDocument,
  doc: UploadedDoc,
  docNumber: number,
  selectPages: (pageTexts: string[]) => number[],
): Promise<ReadDocumentResult> {
  if (!isPdf(doc) && !isImage(doc)) throw unsupportedFile(doc.filename);

  if (isImage(doc)) {
    try {
      await addFirstPageToPdf(merged, doc);
    } catch {
      throw unreadableFile(doc.filename);
    }
    return { texts: [], pageLabels: [`Document ${docNumber} (${doc.filename})`] };
  }

  let pages: string[];
  try {
    pages = await getAllPagesText(doc.bytes);
  } catch {
    throw unreadableFile(doc.filename);
  }

  const selected = selectPages(pages);
  const texts: string[] = [];
  const pageLabels: string[] = [];
  for (const pageIndex of selected) {
    const label = `Document ${docNumber} (${doc.filename}) page ${pageIndex + 1}`;
    pageLabels.push(label);
    const text = pages[pageIndex];
    if (hasEnoughText(text)) texts.push(`${label}:\n${text}`);
  }

  try {
    await addPagesOrRender(merged, doc, selected);
  } catch {
    throw unreadableFile(doc.filename);
  }
  return { texts, pageLabels };
}
