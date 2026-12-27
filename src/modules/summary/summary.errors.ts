import { AppError } from '../../errors/app-error';

export function storyExists() {
  return new AppError(
    409,
    'story_exists',
    'The purpose, use of funds and exit are already written.',
  );
}

export function storyEmpty() {
  return new AppError(422, 'story_empty', 'There is not enough on the case to write from.');
}
