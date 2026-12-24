import { invalidSignature } from './consent.errors';

/*
 * Checks on what the borrower signs with: the PNG drawn (or typed) on the page, and the name they
 * type, which must be the name on the account they are signed in to.
 */

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const MAX_SIGNATURE_BYTES = 300 * 1024;
const MAX_SIDE = 4000;
// Below this many inked pixels a signature is a dot or a slip, not a signature.
const MIN_INK_PIXELS = 150;
const MIN_INK_WIDTH = 40;

// A PNG as base64, with or without its data: URL prefix. Returns the decoded bytes.
export async function readSignature(base64: string): Promise<Uint8Array> {
  const data = base64.replace(/^data:image\/png;base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw invalidSignature('The signature could not be read.');
  }
  const bytes = new Uint8Array(Buffer.from(data, 'base64'));

  if (bytes.length > MAX_SIGNATURE_BYTES) {
    throw invalidSignature('The signature image is too large.');
  }
  if (bytes.length < 33 || PNG_MAGIC.some((byte, index) => bytes[index] !== byte)) {
    throw invalidSignature('The signature must be a PNG image.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0 || width > MAX_SIDE || height > MAX_SIDE) {
    throw invalidSignature('The signature image has an unexpected size.');
  }

  await checkInk(bytes);
  return bytes;
}

// Decodes the image and counts the pixels that are not transparent or white.
async function checkInk(bytes: Uint8Array) {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  let image;
  try {
    image = await loadImage(Buffer.from(bytes));
  } catch {
    throw invalidSignature('The signature could not be read.');
  }
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, image.width, image.height).data;

  let ink = 0;
  let left = image.width;
  let right = -1;
  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    const light = Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
    if (alpha < 64 || light > 230) continue;
    ink++;
    const x = (index / 4) % image.width;
    if (x < left) left = x;
    if (x > right) right = x;
  }
  if (ink < MIN_INK_PIXELS || right - left < MIN_INK_WIDTH) {
    throw invalidSignature('The signature is empty or too small. Sign again.');
  }
}

// Lower case words without accents or punctuation; a hyphen splits words.
function nameWords(name: string) {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

// The typed name must start with the account's first name and end with its last name, so a
// middle name may sit between them. Case, accents and punctuation do not matter.
export function nameMatches(typed: string, firstName: string, lastName: string) {
  const words = nameWords(typed);
  const first = nameWords(firstName);
  const last = nameWords(lastName);
  if (first.length === 0 || last.length === 0) return false;
  if (words.length < first.length + last.length) return false;
  const startsRight = first.every((word, index) => words[index] === word);
  const endsRight = last.every((word, index) => words[words.length - last.length + index] === word);
  return startsRight && endsRight;
}

// The browser's IANA time zone, or null when it is not one this server knows.
export function validTimeZone(timeZone: string | undefined) {
  if (!timeZone) return null;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone });
    return timeZone;
  } catch {
    return null;
  }
}
