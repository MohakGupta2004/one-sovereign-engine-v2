import { createCanvas, loadImage } from '@napi-rs/canvas';
import { z } from 'zod';

import type { FoundPicture } from './picture-finder';

export const PICTURE_KINDS = [
  'FRONT',
  'REAR',
  'STREET',
  'SITE',
  'KITCHEN',
  'LIVING',
  'BEDROOM',
  'BATHROOM',
  'OUTDOOR',
  'AERIAL_MAP',
  'LOCATION_MAP',
  'ZONING_MAP',
  'PLOT_MAP',
  'FLOOR_PLAN',
  'OTHER',
] as const;

export type PictureKind = (typeof PICTURE_KINDS)[number];

// The longest side of the copies sent to the AI.
const COPY_SIZE = 512;
// The size in pixels of one dot of the number drawn on a copy.
const DOT = 6;
// Each digit as 5 rows of 3 dots. Drawn as squares, so the server needs no fonts.
const DIGITS = [
  ['###', '# #', '# #', '# #', '###'],
  [' # ', '## ', ' # ', ' # ', '###'],
  ['###', '  #', '###', '#  ', '###'],
  ['###', '  #', '###', '  #', '###'],
  ['# #', '# #', '###', '  #', '  #'],
  ['###', '#  ', '###', '  #', '###'],
  ['###', '#  ', '###', '# #', '###'],
  ['###', '  #', '  #', '  #', '  #'],
  ['###', '# #', '###', '# #', '###'],
  ['###', '# #', '###', '  #', '###'],
];

export const PICTURE_PROMPT = `You name the pictures cut out of real estate appraisal reports (British Columbia, Canada).
Each image has its number drawn in the top left corner. The list in the message says, for each number, which document and page it is from, where it sits on the page, and the text of that page.
Answer with one entry per picture.

- number: the number drawn on the picture.
- kind: FRONT, REAR, STREET, SITE, KITCHEN, LIVING, BEDROOM, BATHROOM, OUTDOOR, AERIAL_MAP, LOCATION_MAP, ZONING_MAP, PLOT_MAP, FLOOR_PLAN or OTHER.
- is_subject: true only when the picture shows the subject property, or a map or plan of it.
- clarity: 3 = shows the property clearly, 2 = partly, 1 = poorly.
- caption: the caption of this picture as printed in the page text, or null.

Rules:
- Use the printed caption first and the picture second.
- SITE is land clearing or construction work on the subject property, even when the caption says "street view". STREET is a view of the road or surroundings.
- A caption with an address that is not a subject address: is_subject is false.
- A view from the property, which shows the neighbours, is OTHER.
- FLOOR_PLAN is the full plan of the unit. A key plan or a cut-off part of a plan page is OTHER.
- Laundry, closet, den, electrical panel, logo, watermark, chart and statistics map are OTHER.
- When unsure whether a picture is the subject property, is_subject is false.`;

export const pictureSchema = z.object({
  pictures: z.array(
    z.object({
      number: z.number().int(),
      kind: z.enum(PICTURE_KINDS),
      is_subject: z.boolean(),
      clarity: z.number().int(),
      caption: z.string().nullable(),
    }),
  ),
});

export type PictureAnswer = z.infer<typeof pictureSchema>['pictures'][number];

// Pictures are numbered from 1, in the order of the list.
export function buildPicturePrompt(addresses: string[], pictures: FoundPicture[]) {
  let prompt = 'Subject property addresses:';
  for (const address of addresses) prompt += `\n- ${address}`;

  for (let index = 0; index < pictures.length; index++) {
    const picture = pictures[index];
    prompt += `\n\nPicture ${index + 1}: document ${picture.documentNumber}, page ${picture.pageNumber}, `;
    prompt += `${picture.position} of ${picture.countOnPage} from the top. Page text:\n`;
    prompt += picture.pageText;
  }
  return prompt;
}

// A small copy of a picture with its number in the top left corner, so the AI can't miscount.
export async function toNumberedCopy(png: Uint8Array, number: number): Promise<Uint8Array> {
  const image = await loadImage(png);
  const scale = Math.min(1, COPY_SIZE / Math.max(image.width, image.height));
  const width = Math.round(image.width * scale);
  const height = Math.round(image.height * scale);

  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, width, height);

  const digits = String(number);
  context.fillStyle = 'white';
  context.fillRect(0, 0, (digits.length * 4 + 1) * DOT, 7 * DOT);
  context.fillStyle = 'black';
  for (let place = 0; place < digits.length; place++) {
    const rows = DIGITS[Number(digits[place])];
    for (let row = 0; row < rows.length; row++) {
      for (let column = 0; column < 3; column++) {
        if (rows[row][column] !== '#') continue;
        context.fillRect((place * 4 + 1 + column) * DOT, (row + 1) * DOT, DOT, DOT);
      }
    }
  }
  return canvas.encode('png');
}
