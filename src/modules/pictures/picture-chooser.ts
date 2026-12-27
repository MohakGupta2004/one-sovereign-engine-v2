import { type Template, isConstructionTemplate } from '../summary/template';
import type { FoundPicture } from './picture-finder';
import type { PictureAnswer, PictureKind } from './picture-prompt';

// The kinds each slot takes, best first. Slot 1 is the first list.
const PURCHASE_SLOTS: PictureKind[][] = [
  ['FRONT', 'STREET'],
  ['KITCHEN'],
  ['LIVING'],
  ['BATHROOM', 'BEDROOM'],
  ['LOCATION_MAP'],
  ['FLOOR_PLAN', 'AERIAL_MAP'],
];
const CONSTRUCTION_SLOTS: PictureKind[][] = [
  ['SITE', 'FRONT', 'STREET'],
  ['AERIAL_MAP'],
  ['LOCATION_MAP'],
  ['ZONING_MAP', 'PLOT_MAP'],
  ['SITE', 'STREET', 'REAR'],
  ['FLOOR_PLAN'],
];

export type AllowedPicture = {
  found: FoundPicture;
  kind: PictureKind;
  clarity: number;
  caption: string | null;
};

export type ChosenPicture = { slot: number; picture: AllowedPicture };

// The pictures of the subject property, in the order they were found. An answer with a number
// that no picture has, or that another answer also has, is not trusted.
function allowedPictures(found: FoundPicture[], answers: PictureAnswer[]) {
  const allowed: AllowedPicture[] = [];
  for (let index = 0; index < found.length; index++) {
    const matches = answers.filter((answer) => answer.number === index + 1);
    if (matches.length !== 1) continue;

    const { kind, is_subject, clarity, caption } = matches[0];
    if (!is_subject || kind === 'OTHER') continue;
    allowed.push({ found: found[index], kind, clarity, caption });
  }
  return allowed;
}

// The clearest unused picture of the first kind that has one; the earliest among equals.
function pickPicture(kinds: PictureKind[], pictures: AllowedPicture[]) {
  for (const kind of kinds) {
    let best: AllowedPicture | null = null;
    for (const picture of pictures) {
      if (picture.kind !== kind) continue;
      if (best === null || picture.clarity > best.clarity) best = picture;
    }
    if (best) return best;
  }
  return null;
}

// A slot with no picture of its kinds stays empty.
export function choosePictures(
  found: FoundPicture[],
  answers: PictureAnswer[],
  template: Template,
) {
  let slots = PURCHASE_SLOTS;
  if (isConstructionTemplate(template)) slots = CONSTRUCTION_SLOTS;

  const chosen: ChosenPicture[] = [];
  let others = allowedPictures(found, answers);
  for (let index = 0; index < slots.length; index++) {
    const picture = pickPicture(slots[index], others);
    if (!picture) continue;
    chosen.push({ slot: index + 1, picture });
    others = others.filter((other) => other !== picture);
  }
  return { chosen, others };
}
