import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';

import { aiAnswerIncomplete } from '../src/ai/ai.errors';
import type { AiClient } from '../src/ai/openai-client';
import { createApp } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/logger';
import { choosePictures } from '../src/modules/pictures/picture-chooser';
import { type FoundPicture, findPictures } from '../src/modules/pictures/picture-finder';
import {
  type PictureAnswer,
  type PictureKind,
  buildPicturePrompt,
  toNumberedCopy,
} from '../src/modules/pictures/picture-prompt';
import {
  InMemoryDocumentRepository,
  InMemoryDocumentStorage,
  InMemoryExtractRepository,
  InMemoryPictureRepository,
  InMemoryPropertyRepository,
  borrowerAuth,
  brokerAuth,
  createTestApp,
  testConfig,
} from './helpers/test-app';

const PDF = 'application/pdf';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
const TEXT =
  'This first page of the document has enough text for the extractor to read it directly.';
const logger = createLogger(testConfig);

// A block pattern, different for every seed.
function drawPattern(seed: number, width = 600, height = 400) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      const grey = (seed * 53 + row * 71 + column * 113 + row * column * seed * 29) % 256;
      context.fillStyle = `rgb(${grey}, ${grey}, ${grey})`;
      context.fillRect((column * width) / 4, (row * height) / 4, width / 4, height / 4);
    }
  }
  return canvas;
}

type Placed = { seed: number; x: number; y: number; width: number; height: number };
type PageContent = { images: Placed[]; text?: string };

function photo(seed: number, y = 480): Placed {
  return { seed, x: 100, y, width: 300, height: 200 };
}

async function createPdf(pages: PageContent[]) {
  const document = await PDFDocument.create();
  for (const content of pages) {
    const page = document.addPage([612, 792]);
    if (content.text) {
      page.drawText(content.text, { x: 30, y: 760, size: 8, maxWidth: 550, lineHeight: 9 });
    }
    for (const { seed, x, y, width, height } of content.images) {
      const image = await document.embedPng(drawPattern(seed).toBuffer('image/png'));
      page.drawImage(image, { x, y, width, height });
    }
  }
  return document.save();
}

function pdfDoc(bytes: Uint8Array, filename = 'appraisal.pdf') {
  return { filename, mimeType: PDF, bytes };
}

async function find(pages: PageContent[]) {
  return findPictures([pdfDoc(await createPdf(pages))], logger);
}

async function pixel(bytes: Uint8Array, x: number, y: number) {
  const image = await loadImage(bytes);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3));
}

describe('picture finder', () => {
  it('cuts out one image as one picture', async () => {
    const { pictures, complete } = await find([{ images: [photo(1)], text: 'Front view' }]);

    expect(pictures).toHaveLength(1);
    expect(complete).toBe(true);
    expect(pictures[0].pageText).toBe('Front view');
    const image = await loadImage(pictures[0].png);
    expect([image.width, image.height]).toEqual([600, 400]);
  });

  it('joins an image cut into 25 strips', async () => {
    const whole = drawPattern(2);
    const document = await PDFDocument.create();
    const page = document.addPage([612, 792]);
    for (let index = 0; index < 25; index++) {
      const strip = createCanvas(600, 16);
      strip.getContext('2d').drawImage(whole, 0, index * 16, 600, 16, 0, 0, 600, 16);
      const image = await document.embedPng(strip.toBuffer('image/png'));
      page.drawImage(image, { x: 100, y: 680 - (index + 1) * 8, width: 300, height: 8 });
    }

    const { pictures } = await findPictures([pdfDoc(await document.save())], logger);

    expect(pictures).toHaveLength(1);
    const image = await loadImage(pictures[0].png);
    expect([image.width, image.height]).toEqual([600, 400]);
  });

  it('drops a logo, a letterhead, a frame and a full-page scan', async () => {
    const { pictures } = await find([
      {
        images: [
          { seed: 1, x: 30, y: 740, width: 80, height: 40 },
          { seed: 2, x: 50, y: 660, width: 500, height: 70 },
          { seed: 3, x: 95, y: 195, width: 310, height: 210 },
          { seed: 4, x: 100, y: 200, width: 300, height: 200 },
        ],
      },
      { images: [{ seed: 5, x: 0, y: 0, width: 612, height: 792 }] },
    ]);

    expect(pictures.map((picture) => picture.pageNumber)).toEqual([1]);
    const image = await loadImage(pictures[0].png);
    expect([image.width, image.height]).toEqual([600, 400]);
  });

  it('takes nothing from pages with comparables or with much text', async () => {
    const { pictures } = await find([
      { images: [photo(1)], text: 'COMPARABLE SALE #1' },
      { images: [photo(2)], text: 'Comparable No. 1' },
      { images: [photo(3)], text: 'INDEX NO. 4' },
      { images: [photo(4)], text: 'DIRECT COMPARISON APPROACH' },
      { images: [photo(5)], text: 'A form with many words. '.repeat(80) },
    ]);

    expect(pictures).toEqual([]);
  });

  it('gives a repeated picture once, keeping the last', async () => {
    const bytes = await createPdf([{ images: [photo(1)] }, { images: [photo(1), photo(2, 100)] }]);

    const once = await findPictures([pdfDoc(bytes)], logger);
    const twice = await findPictures([pdfDoc(bytes), pdfDoc(bytes, 'copy.pdf')], logger);

    expect(once.pictures.map((picture) => picture.pageNumber)).toEqual([2, 2]);
    expect(once.allHashes).toHaveLength(3);
    expect(twice.pictures).toHaveLength(2);
    expect(twice.pictures.map((picture) => picture.documentNumber)).toEqual([2, 2]);
  });

  it('keeps at most 40 pictures', async () => {
    const pages = [];
    for (let seed = 0; seed < 41; seed++) pages.push({ images: [photo(seed)] });

    const { pictures, allHashes } = await find(pages);

    expect(pictures).toHaveLength(40);
    expect(allHashes).toHaveLength(41);
  });

  it('cuts in the right place when the page does not start at 0,0', async () => {
    const half = createCanvas(600, 400);
    const context = half.getContext('2d');
    context.fillStyle = 'red';
    context.fillRect(0, 0, 600, 400);
    context.fillStyle = 'blue';
    context.fillRect(300, 0, 300, 400);
    const document = await PDFDocument.create();
    const page = document.addPage([612, 792]);
    page.setMediaBox(100, 200, 612, 792);
    const image = await document.embedPng(half.toBuffer('image/png'));
    page.drawImage(image, { x: 200, y: 500, width: 300, height: 200 });

    const { pictures } = await findPictures([pdfDoc(await document.save())], logger);

    expect(await pixel(pictures[0].png, 3, 3)).toEqual([255, 0, 0]);
    expect(await pixel(pictures[0].png, 596, 396)).toEqual([0, 0, 255]);
  });

  it('says when a file cannot be read', async () => {
    const good = await createPdf([{ images: [photo(1)] }]);

    const result = await findPictures(
      [pdfDoc(new Uint8Array([1, 2, 3])), pdfDoc(good), { ...pdfDoc(good), mimeType: 'image/png' }],
      logger,
    );

    expect(result.complete).toBe(false);
    expect(result.pictures).toHaveLength(1);
  });

  it('numbers the copies for the AI and leaves the picture as it is', async () => {
    const png = await drawPattern(1).encode('png');
    const before = new Uint8Array(png);

    const copy = await toNumberedCopy(png, 12);

    const image = await loadImage(copy);
    expect([image.width, image.height]).toEqual([512, 341]);
    // The white box, and the first dot of the "1".
    expect(await pixel(copy, 1, 1)).toEqual([255, 255, 255]);
    expect(await pixel(copy, 14, 8)).toEqual([0, 0, 0]);
    expect(new Uint8Array(png)).toEqual(before);
  });

  it('puts the addresses first in the prompt', async () => {
    const { pictures } = await find([{ images: [photo(1), photo(2, 100)], text: 'Kitchen' }]);

    const prompt = buildPicturePrompt(['123 Main Street'], pictures);

    expect(prompt.startsWith('Subject property addresses:\n- 123 Main Street')).toBe(true);
    expect(prompt).toContain(
      'Picture 2: document 1, page 1, 2 of 2 from the top. Page text:\nKitchen',
    );
  });
});

// Chooser input: the picture numbers follow the order of the list.
function choose(
  kinds: (PictureKind | [PictureKind, number, boolean?])[],
  template: 'PURCHASE' | 'REFINANCE' | 'CONSTRUCTION' | 'CONSTRUCTION_REFINANCE' = 'PURCHASE',
) {
  const found: FoundPicture[] = [];
  const answers: PictureAnswer[] = [];
  for (let index = 0; index < kinds.length; index++) {
    const item = kinds[index];
    const [kind, clarity, isSubject] = typeof item === 'string' ? [item, 3, true] : item;
    found.push({ pageNumber: index + 1 } as FoundPicture);
    const number = index + 1;
    answers.push({ number, kind, clarity, is_subject: isSubject ?? true, caption: null });
  }
  return { found, answers, result: choosePictures(found, answers, template) };
}

// "slot:number" of the chosen pictures.
function slots(result: ReturnType<typeof choosePictures>) {
  return result.chosen.map((item) => `${item.slot}:${item.picture.found.pageNumber}`);
}

describe('picture chooser', () => {
  it('fills the purchase slots, and the same for a refinance', () => {
    const kinds: PictureKind[] = [
      'LOCATION_MAP',
      'FLOOR_PLAN',
      'BATHROOM',
      'LIVING',
      'KITCHEN',
      'FRONT',
      'BEDROOM',
    ];

    for (const template of ['PURCHASE', 'REFINANCE'] as const) {
      const { result } = choose(kinds, template);
      expect(slots(result)).toEqual(['1:6', '2:5', '3:4', '4:3', '5:1', '6:2']);
      expect(result.others.map((picture) => picture.kind)).toEqual(['BEDROOM']);
    }
  });

  it('fills the construction slots', () => {
    const kinds: PictureKind[] = [
      'STREET',
      'SITE',
      'AERIAL_MAP',
      'LOCATION_MAP',
      'ZONING_MAP',
      'STREET',
      'KITCHEN',
    ];

    for (const template of ['CONSTRUCTION', 'CONSTRUCTION_REFINANCE'] as const) {
      const { result } = choose(kinds, template);
      // No floor plan: slot 6 stays empty.
      expect(slots(result)).toEqual(['1:2', '2:3', '3:4', '4:5', '5:1']);
      expect(result.others.map((picture) => picture.kind)).toEqual(['STREET', 'KITCHEN']);
    }
  });

  it('takes a fallback kind, then the clearest, then the earliest', () => {
    const { result } = choose([
      ['STREET', 2],
      ['STREET', 3],
      ['STREET', 3],
      ['BEDROOM', 1],
      ['AERIAL_MAP', 3],
    ]);

    expect(slots(result)).toEqual(['1:2', '4:4', '6:5']);
  });

  it('leaves out other properties, OTHER, and unknown or repeated numbers', () => {
    const { found, answers } = choose([['FRONT', 3, false], 'OTHER', 'KITCHEN', 'LIVING']);
    answers.push({ ...answers[2], kind: 'FRONT' });
    answers.push({ ...answers[3], number: 9 });

    const result = choosePictures(found, answers, 'PURCHASE');

    expect(slots(result)).toEqual(['3:4']);
    expect(result.others).toEqual([]);
  });
});

type Shown = { pictureId: string; source: string; caption: string | null; position: number | null };

// Says what each picture is, by its number. Tests change the answers.
function createFakeAi() {
  const answers = {
    kinds: ['FRONT', 'KITCHEN', 'BEDROOM'] as PictureKind[],
    captions: [null, 'Kitchen with island'] as (string | null)[],
    error: null as Error | null,
    calls: [] as { prompt: string; images: number; detail: string }[],
  };
  const usage = { input_tokens: 1000, output_tokens: 100 };

  const methods = {
    parseImages: async (
      model: string,
      system: string,
      prompt: string,
      images: Uint8Array[],
      detail: string,
    ) => {
      answers.calls.push({ prompt, images: images.length, detail });
      if (answers.error) throw answers.error;
      const pictures = images.map((image, index) => ({
        number: index + 1,
        kind: answers.kinds[index] ?? 'BEDROOM',
        is_subject: true,
        clarity: 3,
        caption: answers.captions[index] ?? null,
      }));
      return { data: { pictures }, usage };
    },
    parseFile: async () => {
      const property = {
        proposed_address: '123 Main Street',
        legal_description: null,
        pid: null,
        appraised_value: 500000,
        as_completed_value: null,
        as_completed_includes_gst: null,
        land_value: null,
        appraiser: null,
        description: null,
        lot_size: null,
        lot_size_unit: null,
        living_space: null,
        living_space_unit: null,
        year_built: null,
        bedrooms: null,
        bathrooms: null,
      };
      return { data: { properties: [property] }, usage };
    },
  };
  return { ai: methods as unknown as AiClient, answers };
}

async function setup() {
  const extract = new InMemoryExtractRepository();
  const property = new InMemoryPropertyRepository();
  const documents = new InMemoryDocumentRepository(extract);
  const pictures = new InMemoryPictureRepository();
  const storage = new InMemoryDocumentStorage();
  const fake = createFakeAi();
  const app = createTestApp({ extract, property, documents, pictures, storage, ai: fake.ai });
  const caseRow = await extract.createCase({ caseName: 'Roe purchase', noOfApplicant: 1 });
  const caseId = caseRow.caseId;
  const path = `/api/v1/cases/${caseId}/pictures`;

  return { app, extract, documents, pictures, storage, answers: fake.answers, caseId, path };
}

type Context = Awaited<ReturnType<typeof setup>>;

async function addAppraisal(context: Context, seeds: number[], bytes?: Uint8Array) {
  const documentId = Bun.randomUUIDv7();
  const objectId = `cases/${context.caseId}/${documentId}.pdf`;
  await context.documents.createDocument({
    documentId,
    caseId: context.caseId,
    type: 'APPRAISAL',
    objectId,
    filename: 'appraisal.pdf',
    mimeType: PDF,
    sizeBytes: 100,
    uploadedBy: 'BROKER',
  });
  await context.documents.markUploaded(documentId, 100, PDF);
  const pages = seeds.map((seed) => ({ images: [photo(seed)], text: TEXT }));
  await context.storage.write(objectId, bytes ?? (await createPdf(pages)), PDF);
  return documentId;
}

function send(context: Context, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path = '') {
  return request(context.app)
    [method](context.path + path)
    .set('Authorization', brokerAuth());
}

function extractPictures(context: Context) {
  return send(context, 'post', '/extract');
}

async function listPictures(context: Context): Promise<Shown[]> {
  const response = await send(context, 'get').expect(200);
  return response.body.pictures;
}

function upload(context: Context, files: Uint8Array[]) {
  let call = send(context, 'post');
  for (let index = 0; index < files.length; index++) {
    call = call.attach('pictures', Buffer.from(files[index]), `photo${index}.png`);
  }
  return call;
}

function png(seed: number) {
  return drawPattern(seed, 60, 40).toBuffer('image/png');
}

async function runPipeline(context: Context) {
  await request(context.app)
    .post(`/api/v1/cases/${context.caseId}/pipeline`)
    .set('Authorization', brokerAuth())
    .send({ mode: 'all' })
    .expect(202);
  while (true) {
    const response = await request(context.app)
      .get(`/api/v1/cases/${context.caseId}/documents`)
      .set('Authorization', brokerAuth());
    if (!response.body.running) {
      const notifications = await context.documents.listNotifications(1);
      return { message: notifications[0].message, steps: response.body.steps };
    }
    await Bun.sleep(5);
  }
}

describe('GET and POST /cases/:caseId/pictures', () => {
  it('stores uploads as JPEG, last on the summary, and gives no more than 12 a place', async () => {
    const context = await setup();
    expect(await listPictures(context)).toEqual([]);

    const files = [];
    for (let seed = 0; seed < 10; seed++) files.push(png(seed));
    await upload(context, files).expect(201);
    const response = await upload(context, [png(11), png(12), png(13)]).expect(201);

    const pictures: (Shown & { url: string })[] = response.body.pictures;
    expect(pictures.map((picture) => picture.position)).toEqual([
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      null,
    ]);
    expect(pictures[0]).toEqual({
      pictureId: pictures[0].pictureId,
      source: 'BROKER',
      caption: null,
      position: 1,
      url: `https://storage.test/get/cases/${context.caseId}/pictures/${pictures[0].pictureId}.jpg`,
    });
    const objectId = `cases/${context.caseId}/pictures/${pictures[0].pictureId}.jpg`;
    expect((await context.storage.stat(objectId))?.mimeType).toBe('image/jpeg');
  });

  it('shrinks a big picture and turns a phone photo upright', async () => {
    const context = await setup();
    const wide = createCanvas(3000, 1500);
    const drawing = wide.getContext('2d');
    drawing.fillStyle = 'red';
    drawing.fillRect(0, 0, 1500, 1500);
    drawing.fillStyle = 'blue';
    drawing.fillRect(1500, 0, 1500, 1500);
    const jpeg = wide.toBuffer('image/jpeg', 95);
    // An EXIF block with orientation 6: turn a quarter clockwise to view.
    const exif = Buffer.from([
      0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12,
      0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
    ]);
    const turned = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);

    const response = await upload(context, [turned]).expect(201);

    const id = response.body.pictures[0].pictureId;
    const stored = await context.storage.read(`cases/${context.caseId}/pictures/${id}.jpg`);
    const image = await loadImage(stored);
    expect([image.width, image.height]).toEqual([1000, 2000]);
    // The left half is now on top.
    const [red, , blue] = await pixel(stored, 500, 100);
    expect(red).toBeGreaterThan(200);
    expect(blue).toBeLessThan(60);
  });

  it('refuses bad files and stores nothing', async () => {
    const context = await setup();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');

    const notImage = await upload(context, [png(1), svg]);
    const broken = await upload(context, [png(1).subarray(0, 20)]);
    // Cut off halfway: these would be drawn as half a picture.
    const jpeg = drawPattern(1).toBuffer('image/jpeg', 95);
    const halfJpeg = await upload(context, [jpeg.subarray(0, jpeg.length / 2)]);
    const halfPng = await upload(context, [png(1).subarray(0, png(1).length / 2)]);
    const tooLarge = await upload(context, [new Uint8Array(20 * 1024 * 1024 + 1)]);
    const none = await send(context, 'post');

    expect(notImage.body.error.code).toBe('unsupported_file');
    expect(broken.body.error.code).toBe('unsupported_file');
    expect(halfJpeg.body.error.code).toBe('unsupported_file');
    expect(halfPng.body.error.code).toBe('unsupported_file');
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe('file_too_large');
    expect(none.body.error.code).toBe('no_files');
    expect(context.storage.count()).toBe(0);
  });

  it('allows 40 uploaded pictures', async () => {
    const context = await setup();
    const files = [];
    for (let seed = 0; seed < 10; seed++) files.push(png(seed));
    for (let round = 0; round < 4; round++) await upload(context, files).expect(201);

    const response = await upload(context, [png(1)]);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('too_many_pictures');
  });
});

describe('editing pictures', () => {
  it('orders, captions and deletes', async () => {
    const context = await setup();
    await upload(context, [png(1), png(2), png(3)]).expect(201);
    const [first, second, third] = await listPictures(context);

    const ordered = await send(context, 'put', '/order')
      .send({ pictureIds: [third.pictureId, first.pictureId] })
      .expect(200);
    expect(
      ordered.body.pictures.map((picture: Shown) => [picture.pictureId, picture.position]),
    ).toEqual([
      [third.pictureId, 1],
      [first.pictureId, 2],
      [second.pictureId, null],
    ]);

    await send(context, 'patch', `/${first.pictureId}`).send({ caption: '  Front  ' }).expect(200);
    expect((await listPictures(context))[1].caption).toBe('Front');
    await send(context, 'patch', `/${first.pictureId}`).send({ caption: '  ' }).expect(200);
    expect((await listPictures(context))[1].caption).toBeNull();

    const removed = await send(context, 'delete', `/${third.pictureId}`).expect(200);
    expect(removed.body.pictures).toHaveLength(2);
    expect(context.storage.count()).toBe(2);
  });

  it('refuses wrong ids and bodies', async () => {
    const context = await setup();
    await upload(context, [png(1)]).expect(201);
    const [picture] = await listPictures(context);
    const other = await context.extract.createCase({ caseName: 'Other', noOfApplicant: 1 });
    const otherPath = `/api/v1/cases/${other.caseId}/pictures/${picture.pictureId}`;

    const otherCase = await request(context.app)
      .delete(otherPath)
      .set('Authorization', brokerAuth());
    const unknown = await send(context, 'put', '/order').send({ pictureIds: [MISSING_ID] });
    const twice = await send(context, 'put', '/order').send({
      pictureIds: [picture.pictureId, picture.pictureId],
    });
    const long = await send(context, 'patch', `/${picture.pictureId}`).send({
      caption: 'a'.repeat(201),
    });
    const thirteen = await send(context, 'put', '/order').send({
      pictureIds: Array.from({ length: 13 }, () => Bun.randomUUIDv7()),
    });
    const noCase = await request(context.app)
      .get(`/api/v1/cases/${MISSING_ID}/pictures`)
      .set('Authorization', brokerAuth());
    const anonymous = await request(context.app).get(context.path);
    const borrower = await request(context.app)
      .get(context.path)
      .set('Authorization', borrowerAuth());

    expect(otherCase.body.error.code).toBe('picture_not_found');
    expect(unknown.body.error.code).toBe('picture_not_found');
    expect(twice.body.error.code).toBe('invalid_body');
    expect(long.body.error.code).toBe('invalid_body');
    expect(thirteen.body.error.code).toBe('invalid_body');
    expect(noCase.body.error.code).toBe('case_not_found');
    expect(anonymous.status).toBe(401);
    expect(borrower.status).toBe(403);
  });
});

describe('POST /cases/:caseId/pictures/extract', () => {
  it('saves the chosen and the other pictures with captions', async () => {
    const context = await setup();
    context.answers.kinds = ['FRONT', 'KITCHEN', 'KITCHEN'];
    await addAppraisal(context, [1, 2, 3]);

    const response = await extractPictures(context).expect(200);

    const pictures: Shown[] = response.body.pictures;
    expect(pictures.map((picture) => [picture.source, picture.caption, picture.position])).toEqual([
      ['APPRAISAL', 'Front view', 1],
      ['APPRAISAL', 'Kitchen with island', 2],
      ['APPRAISAL', 'Kitchen', null],
    ]);
    expect(context.answers.calls[0]).toMatchObject({ images: 3, detail: 'low' });
    expect((await context.extract.findCase(context.caseId))?.aiCost.toNumber()).toBeGreaterThan(0);

    const refused = await send(context, 'delete', `/${pictures[0].pictureId}`);
    expect(refused.body.error.code).toBe('picture_from_appraisal');
  });

  it('tidies the printed captions', async () => {
    const context = await setup();
    context.answers.kinds = ['FRONT', 'STREET', 'BATHROOM'];
    context.answers.captions = ['FRONT VIEW', '3.   Street  view', '2.5 baths'];
    await addAppraisal(context, [1, 2, 3]);

    const response = await extractPictures(context).expect(200);

    const pictures: Shown[] = response.body.pictures;
    const captions = pictures.map((picture) => picture.caption).sort();
    expect(captions).toEqual(['2.5 baths', 'Front view', 'Street view']);
  });

  it("keeps the broker's order, captions and uploads when read again", async () => {
    const context = await setup();
    await addAppraisal(context, [1, 2]);
    await extractPictures(context).expect(200);
    const [front, kitchen] = await listPictures(context);
    await upload(context, [png(9)]).expect(201);
    const uploaded = (await listPictures(context))[2];
    await send(context, 'put', '/order')
      .send({ pictureIds: [uploaded.pictureId, kitchen.pictureId] })
      .expect(200);
    await send(context, 'patch', `/${kitchen.pictureId}`).send({ caption: 'Mine' }).expect(200);
    // A second copy of the same appraisal and one more picture.
    await addAppraisal(context, [1, 2, 3]);

    const response = await extractPictures(context).expect(200);

    const pictures: Shown[] = response.body.pictures;
    expect(pictures.map((picture) => [picture.pictureId, picture.position])).toEqual([
      [uploaded.pictureId, 1],
      [kitchen.pictureId, 2],
      [pictures[2].pictureId, 3],
      [front.pictureId, null],
    ]);
    expect(pictures[1].caption).toBe('Mine');
  });

  it('deletes appraisal pictures that are gone, and never uploaded ones', async () => {
    const context = await setup();
    const documentId = await addAppraisal(context, [1, 2]);
    await extractPictures(context).expect(200);
    await upload(context, [png(9)]).expect(201);
    await context.documents.deleteDocument(documentId);
    await addAppraisal(context, [2]);

    const response = await extractPictures(context).expect(200);

    const pictures: Shown[] = response.body.pictures;
    expect(pictures.map((picture) => picture.source)).toEqual(['APPRAISAL', 'BROKER']);
    // The two left, and the two appraisals.
    expect(context.storage.count()).toBe(4);
  });

  it('deletes nothing when the AI fails or a file cannot be read', async () => {
    const context = await setup();
    const documentId = await addAppraisal(context, [1, 2]);
    await extractPictures(context).expect(200);
    await context.documents.deleteDocument(documentId);
    await addAppraisal(context, [3]);
    context.answers.error = aiAnswerIncomplete();

    const failed = await extractPictures(context);
    expect(failed.body.error.code).toBe('ai_answer_incomplete');
    expect(await listPictures(context)).toHaveLength(2);

    context.answers.error = null;
    await addAppraisal(context, [], new Uint8Array([1, 2, 3]));
    await extractPictures(context).expect(200);
    expect(await listPictures(context)).toHaveLength(3);
  });

  it('refuses without an appraisal and while something else runs', async () => {
    const context = await setup();
    const early = await extractPictures(context);
    await addAppraisal(context, [1]);

    const both = await Promise.all([extractPictures(context), extractPictures(context)]);

    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('no_appraisal');
    expect(both.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(both.find((response) => response.status === 409)?.body.error.code).toBe(
      'pipeline_running',
    );
  });

  it('needs no AI call when the appraisal has no pictures', async () => {
    const context = await setup();
    await addAppraisal(context, []);

    const response = await extractPictures(context);

    expect(response.status).toBe(200);
    expect(context.answers.calls).toEqual([]);
  });

  it('returns 503 without storage or AI', async () => {
    const context = await setup();
    await addAppraisal(context, [1]);
    const repositories = {
      extract: context.extract,
      documents: context.documents,
      pictures: context.pictures,
      property: new InMemoryPropertyRepository(),
    };
    const noStorage = createApp(createContainer(testConfig, repositories));
    const noAi = createApp(
      createContainer(testConfig, { ...repositories, storage: context.storage }),
    );
    const call = (app: typeof noAi) =>
      request(app).post(`${context.path}/extract`).set('Authorization', brokerAuth());

    const list = await request(noStorage).get(context.path).set('Authorization', brokerAuth());
    const storage = await call(noStorage);
    const ai = await call(noAi);

    expect(list.body).toEqual({ pictures: [] });
    expect(storage.body.error.code).toBe('storage_unavailable');
    expect(ai.body.error.code).toBe('ai_unavailable');
  });
});

describe('pictures and the rest of the case', () => {
  it('adds the pictures in a pipeline run', async () => {
    const context = await setup();
    await context.extract.updateCase(context.caseId, {
      purpose: 'a',
      useOfFunds: 'b',
      exitStrategy: 'c',
    });
    await addAppraisal(context, [1, 2]);

    const { message } = await runPipeline(context);

    expect(message).toBe('Roe purchase: 1 read, 0 failed. 2 pictures added to the summary.');
    expect(await listPictures(context)).toHaveLength(2);
  });

  it('finishes the run when the pictures fail', async () => {
    const context = await setup();
    await context.extract.updateCase(context.caseId, {
      purpose: 'a',
      useOfFunds: 'b',
      exitStrategy: 'c',
    });
    context.answers.error = aiAnswerIncomplete();
    await addAppraisal(context, [1]);

    const { message, steps } = await runPipeline(context);

    expect(message).toBe('Roe purchase: 1 read, 0 failed.');
    const step = steps.find((row: { type: string }) => row.type === 'APPRAISAL');
    expect(step.status).toBe('DONE');
    expect(await listPictures(context)).toEqual([]);
  });

  it('removes the stored pictures with the case', async () => {
    const context = await setup();
    await upload(context, [png(1), png(2)]).expect(201);

    await request(context.app)
      .delete(`/api/v1/extract/cases/${context.caseId}`)
      .set('Authorization', brokerAuth())
      .expect(204);
    await Bun.sleep(5);

    expect(context.storage.count()).toBe(0);
  });

  it('lets the broker clear the numbers of an applicant', async () => {
    const context = await setup();
    const [applicant] = await context.extract.createApplications(context.caseId, [
      { name: 'Alex Roe', assignmentRole: null },
    ]);

    const response = await request(context.app)
      .patch(`/api/v1/extract/applications/${applicant.applicationId}`)
      .set('Authorization', brokerAuth())
      .send({ creditScore: null, annualIncome: null, taxYear: null });

    expect(response.status).toBe(200);
    expect(response.body.creditScore).toBeNull();
  });
});
