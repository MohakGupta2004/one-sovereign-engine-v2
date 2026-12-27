import { type Canvas, type Image, createCanvas, loadImage } from '@napi-rs/canvas';
import { createHash } from 'node:crypto';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import type { PDFPageProxy } from 'unpdf/pdfjs';

import type { Logger } from '../../logger';
import {
  type UploadedDoc,
  getPageText,
  isPdf,
  renderPdfPagesByIndex,
} from '../extract/extractors/base.extractor';

// Picture pages have little text. The form pages have much more, and carry a logo watermark.
const MAX_PAGE_TEXT = 1500;
// Pages with comparable properties: their pictures would show the lender the wrong property.
const COMPARABLE_PHRASES = ['comparable', 'direct comparison approach', 'index no'];
// In points: how far apart two strips of one picture can be.
const STRIP_GAP = 2;
// Shares of the page: smaller is a logo or signature, bigger is a scanned page.
const MIN_PAGE_SHARE = 0.05;
const MAX_PAGE_SHARE = 0.9;
// Longer than this in one direction is a letterhead or footer.
const MAX_SIDE_RATIO = 4;
// A frame holds a box that fills more than this share of it, such as a map shadow.
const MIN_FRAME_FILL = 0.8;
// Pages are rendered at this scale by renderPdfPagesByIndex.
const RENDER_SCALE = 2;
const THUMB_SIZE = 16;
// An average grey difference under this (of 255) is the same picture.
const SAME_PICTURE_DIFFERENCE = 2;
const MAX_PICTURES = 40;

// In viewport points: x and y are the top left corner.
type Box = { x: number; y: number; width: number; height: number };

type Viewport = ReturnType<PDFPageProxy['getViewport']>;

export type FoundPicture = {
  documentNumber: number;
  pageNumber: number;
  // 1 = top of the page.
  position: number;
  countOnPage: number;
  pageText: string;
  png: Uint8Array;
  hash: string;
  // Its own hash and the hashes of the duplicates it stands for.
  hashes: string[];
};

type CutPicture = FoundPicture & { thumb: number[] };

export type FinderResult = {
  pictures: FoundPicture[];
  // Every picture that was cut out, also the duplicates and those over the limit.
  allHashes: string[];
  // False when a document or a page could not be read.
  complete: boolean;
};

export function hashBytes(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

// The transform of `second` followed by `first`, both as PDF matrices.
function multiply(first: number[], second: ArrayLike<number>) {
  return [
    first[0] * second[0] + first[2] * second[1],
    first[1] * second[0] + first[3] * second[1],
    first[0] * second[2] + first[2] * second[3],
    first[1] * second[2] + first[3] * second[3],
    first[0] * second[4] + first[2] * second[5] + first[4],
    first[1] * second[4] + first[3] * second[5] + first[5],
  ];
}

// Where an image lands on the page: a PDF paints every image into the unit square.
function toBox(matrix: number[], viewport: Viewport): Box {
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [cornerX, cornerY] of corners) {
    const pdfX = matrix[0] * cornerX + matrix[2] * cornerY + matrix[4];
    const pdfY = matrix[1] * cornerX + matrix[3] * cornerY + matrix[5];
    const [x, y] = viewport.convertToViewportPoint(pdfX, pdfY);
    xs.push(x);
    ys.push(y);
  }

  // Cut off what sticks out of the page.
  const left = Math.max(Math.min(...xs), 0);
  const top = Math.max(Math.min(...ys), 0);
  const right = Math.min(Math.max(...xs), viewport.width);
  const bottom = Math.min(Math.max(...ys), viewport.height);
  return { x: left, y: top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) };
}

// The box of every image the page paints.
async function readImageBoxes(page: PDFPageProxy, viewport: Viewport) {
  const { OPS } = await getResolvedPDFJS();
  const operators = await page.getOperatorList();

  const boxes: Box[] = [];
  const saved: number[][] = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  for (let index = 0; index < operators.fnArray.length; index++) {
    const operator = operators.fnArray[index];
    const args = operators.argsArray[index];

    if (operator === OPS.save) {
      saved.push(matrix);
    } else if (operator === OPS.restore || operator === OPS.paintFormXObjectEnd) {
      matrix = saved.pop() ?? matrix;
    } else if (operator === OPS.transform) {
      matrix = multiply(matrix, args);
    } else if (operator === OPS.paintFormXObjectBegin) {
      saved.push(matrix);
      if (args[0]) matrix = multiply(matrix, args[0]);
    } else if (operator === OPS.paintImageXObject || operator === OPS.paintInlineImageXObject) {
      boxes.push(toBox(matrix, viewport));
    } else if (operator === OPS.paintImageXObjectRepeat) {
      // pdf.js merges one image painted many times: [id, scaleX, scaleY, [x, y, x, y, ...]].
      const [, scaleX, scaleY, positions] = args;
      for (let at = 0; at < positions.length; at += 2) {
        const place = [scaleX, 0, 0, scaleY, positions[at], positions[at + 1]];
        boxes.push(toBox(multiply(matrix, place), viewport));
      }
    } else if (operator === OPS.paintInlineImageXObjectGroup) {
      // The same for many small inline images: [image, [{ transform }]].
      for (const entry of args[1]) {
        boxes.push(toBox(multiply(matrix, entry.transform), viewport));
      }
    }
  }
  return boxes;
}

// Some PDFs store one picture as many thin strips, one below the other.
function joinStrips(boxes: Box[]) {
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);

  const joined: Box[] = [];
  for (const box of sorted) {
    const above = joined.find(
      (other) =>
        Math.abs(other.x - box.x) < STRIP_GAP &&
        Math.abs(other.width - box.width) < STRIP_GAP &&
        Math.abs(box.y - (other.y + other.height)) < STRIP_GAP,
    );
    if (above) {
      above.height = box.y + box.height - above.y;
    } else {
      joined.push({ ...box });
    }
  }
  return joined;
}

function hasPictureSize(box: Box, viewport: Viewport) {
  const share = (box.width * box.height) / (viewport.width * viewport.height);
  if (share < MIN_PAGE_SHARE || share > MAX_PAGE_SHARE) return false;
  if (box.width > box.height * MAX_SIDE_RATIO) return false;
  return box.height <= box.width * MAX_SIDE_RATIO;
}

function isFrame(box: Box, boxes: Box[]) {
  const area = box.width * box.height;
  for (const other of boxes) {
    const otherArea = other.width * other.height;
    if (otherArea >= area || otherArea <= area * MIN_FRAME_FILL) continue;

    const startsInside = other.x >= box.x - 1 && other.y >= box.y - 1;
    const endsInside =
      other.x + other.width <= box.x + box.width + 1 &&
      other.y + other.height <= box.y + box.height + 1;
    if (startsInside && endsInside) return true;
  }
  return false;
}

async function findPictureBoxes(page: PDFPageProxy) {
  const viewport = page.getViewport({ scale: 1 });
  const boxes = joinStrips(await readImageBoxes(page, viewport));
  const sized = boxes.filter((box) => hasPictureSize(box, viewport));
  return sized.filter((box) => !isFrame(box, sized));
}

function cutBox(image: Image, box: Box): Canvas {
  const width = Math.round(box.width * RENDER_SCALE);
  const height = Math.round(box.height * RENDER_SCALE);
  const x = box.x * RENDER_SCALE;
  const y = box.y * RENDER_SCALE;

  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(image, x, y, width, height, 0, 0, width, height);
  return canvas;
}

// The picture shrunk to a few grey pixels, to compare pictures with each other.
function greyThumb(picture: Canvas) {
  const canvas = createCanvas(THUMB_SIZE, THUMB_SIZE);
  const context = canvas.getContext('2d');
  context.drawImage(picture, 0, 0, THUMB_SIZE, THUMB_SIZE);
  const pixels = context.getImageData(0, 0, THUMB_SIZE, THUMB_SIZE).data;

  const greys: number[] = [];
  for (let at = 0; at < pixels.length; at += 4) {
    greys.push((pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3);
  }
  return greys;
}

function isSamePicture(first: CutPicture, second: CutPicture) {
  let total = 0;
  for (let index = 0; index < first.thumb.length; index++) {
    total += Math.abs(first.thumb[index] - second.thumb[index]);
  }
  return total / first.thumb.length < SAME_PICTURE_DIFFERENCE;
}

// Keeps the last of each: a cover photo comes back later on a page with a caption.
function removeDuplicates(pictures: CutPicture[]) {
  const unique: CutPicture[] = [];
  for (const picture of pictures) {
    const index = unique.findIndex((other) => isSamePicture(other, picture));
    if (index !== -1) {
      picture.hashes.push(...unique[index].hashes);
      unique.splice(index, 1);
    }
    unique.push(picture);
  }
  return unique;
}

// The pictures of one page. Empty for a page with much text or with comparables.
async function readPage(doc: UploadedDoc, page: PDFPageProxy, documentNumber: number) {
  const pageText = await getPageText(page);
  if (pageText.length > MAX_PAGE_TEXT) return [];
  // One space between words, so a phrase broken over two lines still matches.
  const plainText = pageText.toLowerCase().split(/\s+/).join(' ');
  if (COMPARABLE_PHRASES.some((phrase) => plainText.includes(phrase))) return [];

  const boxes = await findPictureBoxes(page);
  if (boxes.length === 0) return [];

  const [rendered] = await renderPdfPagesByIndex(doc.bytes, [page.pageNumber - 1]);
  const image = await loadImage(rendered);

  const pictures: CutPicture[] = [];
  for (let index = 0; index < boxes.length; index++) {
    const canvas = cutBox(image, boxes[index]);
    const png = await canvas.encode('png');
    const hash = hashBytes(png);
    pictures.push({
      documentNumber,
      pageNumber: page.pageNumber,
      position: index + 1,
      countOnPage: boxes.length,
      pageText,
      png,
      hash,
      hashes: [hash],
      thumb: greyThumb(canvas),
    });
  }
  return pictures;
}

// Cuts the pictures of the subject property out of the PDFs. Uploaded images give none.
export async function findPictures(docs: UploadedDoc[], logger: Logger): Promise<FinderResult> {
  const cut: CutPicture[] = [];
  let complete = true;

  for (let index = 0; index < docs.length; index++) {
    const doc = docs[index];
    if (!isPdf(doc)) continue;

    let pdf;
    try {
      // pdf.js takes ownership of the bytes, so give it a copy.
      pdf = await getDocumentProxy(new Uint8Array(doc.bytes));
    } catch (error) {
      logger.warn({ err: error, filename: doc.filename }, 'could not read pictures from a file');
      complete = false;
      continue;
    }

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      try {
        const page = await pdf.getPage(pageNumber);
        cut.push(...(await readPage(doc, page, index + 1)));
      } catch (error) {
        const details = { err: error, filename: doc.filename, pageNumber };
        logger.warn(details, 'could not read pictures from a page');
        complete = false;
      }
    }
  }

  const allHashes = cut.map((picture) => picture.hash);
  const unique = removeDuplicates(cut);
  if (unique.length > MAX_PICTURES) {
    logger.warn({ found: unique.length, kept: MAX_PICTURES }, 'too many pictures, some left out');
  }
  return { pictures: unique.slice(0, MAX_PICTURES), allHashes, complete };
}
