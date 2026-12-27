import { AppError } from '../../errors/app-error';

export function pictureNotFound() {
  return new AppError(404, 'picture_not_found', 'Picture not found.');
}

export function noFiles() {
  return new AppError(400, 'no_files', 'Choose at least one picture to upload.');
}

export function tooManyPictures() {
  return new AppError(409, 'too_many_pictures', 'A case can have at most 40 uploaded pictures.');
}

export function pictureFromAppraisal() {
  const message = 'This picture is from the appraisal. Take it off the summary instead.';
  return new AppError(409, 'picture_from_appraisal', message);
}

export function noAppraisal() {
  return new AppError(409, 'no_appraisal', 'Upload the appraisal for this case first.');
}
