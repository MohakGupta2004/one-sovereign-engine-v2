import { createCanvas, loadImage } from '@napi-rs/canvas';

import { calculateCost } from '../../ai/ai-cost';
import type { AiClient } from '../../ai/openai-client';
import { AppError } from '../../errors/app-error';
import type { PictureSource, SummaryPicture } from '../../generated/prisma/client';
import type { Logger } from '../../logger';
import type { DocumentStorage } from '../../storage/document-storage';
import { fileNotLoaded, storageUnavailable } from '../documents/documents.errors';
import type { DocumentRepository } from '../documents/documents.repository';
import { caseNotFound } from '../extract/extract.errors';
import type { ExtractRepository } from '../extract/extract.repository';
import type { UploadedDoc } from '../extract/extractors';
import { unsupportedFile } from '../extract/extractors/base.extractor';
import type { PropertyRepository } from '../extract/property.repository';
import { getTemplate } from '../summary/template';
import { type AllowedPicture, choosePictures } from './picture-chooser';
import { type FoundPicture, findPictures, hashBytes } from './picture-finder';
import {
  PICTURE_PROMPT,
  type PictureKind,
  buildPicturePrompt,
  pictureSchema,
  toNumberedCopy,
} from './picture-prompt';
import type { PictureRepository } from './picture.repository';
import {
  noAppraisal,
  pictureFromAppraisal,
  pictureNotFound,
  tooManyPictures,
} from './pictures.errors';
import { MAX_SHOWN } from './pictures.schemas';

const MODEL = 'gpt-5.4-mini';

const MAX_BROKER_PICTURES = 40;
// Uploads are shrunk to this many pixels on the longest side.
const MAX_UPLOAD_SIZE = 2000;
const JPEG_QUALITY = 85;
const MAX_CAPTION_LENGTH = 200;
const PNG_START = [0x89, 0x50, 0x4e, 0x47];
const JPEG_START = [0xff, 0xd8, 0xff];
const JPEG_SCAN = 0xda;
const JPEG_END = Buffer.from([0xff, 0xd9]);

// The caption of a picture with none printed. OTHER is never saved.
const KIND_LABELS: Record<PictureKind, string> = {
  FRONT: 'Front view',
  REAR: 'Rear view',
  STREET: 'Street view',
  SITE: 'Site',
  KITCHEN: 'Kitchen',
  LIVING: 'Living area',
  BEDROOM: 'Bedroom',
  BATHROOM: 'Bathroom',
  OUTDOOR: 'Outdoor',
  AERIAL_MAP: 'Aerial map',
  LOCATION_MAP: 'Location map',
  ZONING_MAP: 'Zoning map',
  PLOT_MAP: 'Plot map',
  FLOOR_PLAN: 'Floor plan',
  OTHER: 'Picture',
};

export type UploadedPicture = { filename: string; bytes: Uint8Array };

function startsWith(bytes: Uint8Array, start: number[]) {
  return start.every((byte, index) => bytes[index] === byte);
}

// loadImage draws what it can of a cut-off file without an error, so the end of the file is checked.
function hasEnd(bytes: Buffer) {
  if (startsWith(bytes, PNG_START)) return bytes.includes('IEND');

  // Skip the header blocks first: the small preview inside them has an end marker of its own.
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== JPEG_SCAN) {
    // A lone 0xff is padding before a marker.
    if (bytes[at + 1] === 0xff) at += 1;
    else at += 2 + bytes.readUInt16BE(at + 2);
  }
  return bytes.indexOf(JPEG_END, at) !== -1;
}

// The image as a JPEG no bigger than `maxSize`. A phone photo comes out upright:
// loadImage applies its EXIF orientation.
async function toJpeg(bytes: Uint8Array, maxSize: number) {
  const image = await loadImage(bytes);
  const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));

  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  // JPEG has no transparency, which would turn black.
  context.fillStyle = 'white';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas.encode('jpeg', JPEG_QUALITY);
}

// Checks the bytes themselves: the file name and mime type say nothing for sure.
async function readUpload(file: UploadedPicture) {
  if (!startsWith(file.bytes, PNG_START) && !startsWith(file.bytes, JPEG_START)) {
    throw unsupportedFile(file.filename);
  }
  if (!hasEnd(Buffer.from(file.bytes))) throw unsupportedFile(file.filename);
  try {
    return await toJpeg(file.bytes, MAX_UPLOAD_SIZE);
  } catch {
    throw unsupportedFile(file.filename);
  }
}

// "3.   Street view" -> "Street view", "FRONT VIEW" -> "Front view".
function tidyCaption(printed: string) {
  const text = printed
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text !== text.toUpperCase()) return text;
  return text.charAt(0) + text.slice(1).toLowerCase();
}

function captionFor(picture: AllowedPicture) {
  const caption = tidyCaption(picture.caption ?? '');
  if (caption) return caption.slice(0, MAX_CAPTION_LENGTH);
  return KIND_LABELS[picture.kind];
}

// The position after the last shown picture, or null when the summary is full.
function nextPosition(rows: { position: number | null }[]) {
  let shown = 0;
  let last = 0;
  for (const row of rows) {
    if (row.position === null) continue;
    shown++;
    last = Math.max(last, row.position);
  }
  if (shown >= MAX_SHOWN) return null;
  return last + 1;
}

// The pictures of the executive summary: found in the appraisal or uploaded by the broker.
export class PictureService {
  private repository: PictureRepository;
  private ai: AiClient | null;
  private storage: DocumentStorage | null;
  private extractRepository: ExtractRepository;
  private propertyRepository: PropertyRepository;
  private documentRepository: DocumentRepository;
  private logger: Logger;

  constructor(
    repository: PictureRepository,
    ai: AiClient | null,
    storage: DocumentStorage | null,
    extractRepository: ExtractRepository,
    propertyRepository: PropertyRepository,
    documentRepository: DocumentRepository,
    logger: Logger,
  ) {
    this.repository = repository;
    this.ai = ai;
    this.storage = storage;
    this.extractRepository = extractRepository;
    this.propertyRepository = propertyRepository;
    this.documentRepository = documentRepository;
    this.logger = logger;
  }

  // The shown ones by position, then the others oldest first.
  async list(caseId: string) {
    await this.requireCase(caseId);
    const storage = this.storage;
    if (!storage) return { pictures: [] };

    const rows = await this.repository.list(caseId);
    const shown = rows.filter((row) => row.position !== null);
    shown.sort((a, b) => a.position! - b.position!);
    const hidden = rows.filter((row) => row.position === null);

    const pictures = [...shown, ...hidden].map((row) => ({
      pictureId: row.pictureId,
      source: row.source,
      caption: row.caption,
      position: row.position,
      url: storage.createPreviewUrl(row.objectId, `${row.pictureId}.jpg`),
    }));
    return { pictures };
  }

  async upload(caseId: string, files: UploadedPicture[]) {
    await this.requireCase(caseId);
    this.requireStorage();
    const rows = await this.repository.list(caseId);
    const uploaded = rows.filter((row) => row.source === 'BROKER');
    if (uploaded.length + files.length > MAX_BROKER_PICTURES) throw tooManyPictures();

    // Every file is checked before any is stored.
    const images = [];
    for (const file of files) {
      images.push({ jpeg: await readUpload(file), hash: hashBytes(file.bytes) });
    }

    for (const image of images) {
      const current = await this.repository.list(caseId);
      const position = nextPosition(current);
      await this.save(caseId, 'BROKER', image.jpeg, image.hash, null, position);
    }
    return this.list(caseId);
  }

  async reorder(caseId: string, pictureIds: string[]) {
    await this.requireCase(caseId);
    this.requireStorage();
    const rows = await this.repository.list(caseId);
    for (const pictureId of pictureIds) {
      if (!rows.some((row) => row.pictureId === pictureId)) throw pictureNotFound();
    }

    await this.repository.setOrder(caseId, pictureIds);
    return this.list(caseId);
  }

  async setCaption(caseId: string, pictureId: string, caption: string | null) {
    this.requireStorage();
    await this.requirePicture(caseId, pictureId);
    await this.repository.updateCaption(pictureId, caption || null);
    return this.list(caseId);
  }

  async remove(caseId: string, pictureId: string) {
    const storage = this.requireStorage();
    const picture = await this.requirePicture(caseId, pictureId);
    if (picture.source === 'APPRAISAL') throw pictureFromAppraisal();

    await this.delete(storage, picture);
    return this.list(caseId);
  }

  // Includes every stored picture, so deleting a case leaves nothing behind.
  async listObjectIds(caseId: string) {
    const rows = await this.repository.list(caseId);
    return rows.map((row) => row.objectId);
  }

  // Reads the uploaded appraisals and saves their pictures. Returns how many new ones are shown.
  // What the broker did stays: a picture that is already saved is not touched.
  async extractFromAppraisal(caseId: string) {
    const caseRow = await this.requireCase(caseId);
    const storage = this.requireStorage();
    const docs = await this.loadAppraisals(storage, caseId);

    const found = await findPictures(docs, this.logger);
    const template = getTemplate(caseRow.transactionType, caseRow.isConstruction);
    const { chosen, others } = await this.nameAndChoose(caseId, found.pictures, template);

    // Read now, after the AI call: the broker may have changed things while it ran.
    let rows = await this.repository.list(caseId);
    if (found.complete) {
      for (const row of rows) {
        if (row.source !== 'APPRAISAL' || found.allHashes.includes(row.contentHash)) continue;
        await this.delete(storage, row);
      }
      rows = await this.repository.list(caseId);
    }

    const savedHashes = rows.map((row) => row.contentHash);
    const isNew = (picture: AllowedPicture) =>
      !picture.found.hashes.some((hash) => savedHashes.includes(hash));

    let shown = 0;
    for (const { picture } of chosen) {
      if (!isNew(picture)) continue;
      const position = nextPosition(await this.repository.list(caseId));
      await this.saveFound(caseId, picture, position);
      if (position !== null) shown++;
    }
    for (const picture of others) {
      if (isNew(picture)) await this.saveFound(caseId, picture, null);
    }
    return shown;
  }

  private async loadAppraisals(storage: DocumentStorage, caseId: string) {
    const uploaded = await this.documentRepository.listUploaded(caseId);
    const appraisals = uploaded.filter((document) => document.type === 'APPRAISAL');
    if (appraisals.length === 0) throw noAppraisal();

    const docs: UploadedDoc[] = [];
    for (const document of appraisals) {
      let bytes: Uint8Array;
      try {
        bytes = await storage.read(document.objectId);
      } catch (error) {
        throw fileNotLoaded(document.filename, error);
      }
      docs.push({ filename: document.filename, mimeType: document.mimeType, bytes });
    }
    return docs;
  }

  // One AI call says what each picture shows. A picture it did not name is never offered.
  private async nameAndChoose(
    caseId: string,
    pictures: FoundPicture[],
    template: ReturnType<typeof getTemplate>,
  ) {
    if (pictures.length === 0) return { chosen: [], others: [] };
    if (!this.ai) throw new AppError(503, 'ai_unavailable', 'AI extraction is not configured.');

    const copies = [];
    for (let index = 0; index < pictures.length; index++) {
      copies.push(await toNumberedCopy(pictures[index].png, index + 1));
    }
    const properties = await this.propertyRepository.listByCase(caseId);
    const addresses = properties.map((property) => property.proposedAddress);
    const prompt = buildPicturePrompt(addresses, pictures);

    const result = await this.ai.parseImages(
      MODEL,
      PICTURE_PROMPT,
      prompt,
      copies,
      'low',
      pictureSchema,
    );
    await this.extractRepository.addCaseCost(caseId, calculateCost(MODEL, result.usage));

    return choosePictures(pictures, result.data.pictures, template);
  }

  private async saveFound(caseId: string, picture: AllowedPicture, position: number | null) {
    const jpeg = await toJpeg(picture.found.png, Infinity);
    const caption = captionFor(picture);
    await this.save(caseId, 'APPRAISAL', jpeg, picture.found.hash, caption, position);
  }

  // Storage goes first: a row never points at a missing file.
  private async save(
    caseId: string,
    source: PictureSource,
    jpeg: Uint8Array,
    contentHash: string,
    caption: string | null,
    position: number | null,
  ) {
    const pictureId = Bun.randomUUIDv7();
    const objectId = `cases/${caseId}/pictures/${pictureId}.jpg`;
    await this.requireStorage().write(objectId, jpeg, 'image/jpeg');
    await this.repository.create({
      pictureId,
      caseId,
      objectId,
      source,
      caption,
      position,
      contentHash,
    });
  }

  // The object goes first: if that fails, the row stays and the delete can be tried again.
  private async delete(storage: DocumentStorage, picture: SummaryPicture) {
    await storage.delete(picture.objectId);
    await this.repository.delete(picture.pictureId);
  }

  private requireStorage() {
    if (!this.storage) throw storageUnavailable();
    return this.storage;
  }

  private async requireCase(caseId: string) {
    const caseRow = await this.extractRepository.findCase(caseId);
    if (!caseRow) throw caseNotFound();
    return caseRow;
  }

  private async requirePicture(caseId: string, pictureId: string) {
    await this.requireCase(caseId);
    const rows = await this.repository.list(caseId);
    const picture = rows.find((row) => row.pictureId === pictureId);
    if (!picture) throw pictureNotFound();
    return picture;
  }
}
