import { APIConnectionError, APIError } from 'openai';

import { AppError } from '../errors/app-error';

const MAX_DETAIL_LENGTH = 300;

export function aiRefused(refusal: string) {
  const detail = refusal.slice(0, MAX_DETAIL_LENGTH);
  return new AppError(422, 'ai_refused', `The AI refused to read the document: ${detail}`);
}

export function aiAnswerIncomplete(cause?: unknown) {
  const message = 'The AI stopped before it finished reading the document.';
  return new AppError(502, 'ai_answer_incomplete', message, cause);
}

export function aiAnswerInvalid(cause?: unknown) {
  const message = "The AI's answer did not have the expected values.";
  return new AppError(502, 'ai_answer_invalid', message, cause);
}

// OpenAI's own text, without the status number the SDK puts in front of error.message.
function openAiText(error: APIError) {
  const body = error.error as { message?: unknown } | undefined;
  if (body && typeof body.message === 'string') return body.message;
  return error.message;
}

// Errors that are not from the OpenAI API are returned unchanged.
export function fromOpenAiError(error: unknown, model: string) {
  // Checked first: it is also an APIError, but it has no status.
  if (error instanceof APIConnectionError) {
    return new AppError(503, 'ai_unreachable', 'The server could not reach OpenAI.', error);
  }
  if (!(error instanceof APIError)) return error;

  const status: number | undefined = error.status;
  if (status === 401) {
    // OpenAI's 401 text contains part of the key, so the original error is not passed on to the log.
    const cause = new Error(`OpenAI 401 ${error.code} (request ${error.requestID})`);
    const message = 'OpenAI rejected the API key, so no document was read.';
    return new AppError(503, 'ai_key_invalid', message, cause);
  }
  if (status === 429 && error.code === 'insufficient_quota') {
    const message = 'The OpenAI account has no credit left.';
    return new AppError(503, 'ai_quota_exceeded', message, error);
  }
  if (status === 429 || (status && status >= 500)) {
    const message = 'OpenAI is overloaded or limiting requests right now.';
    return new AppError(503, 'ai_busy', message, error);
  }
  if (status === 403 || status === 404) {
    const message = `This OpenAI key cannot use the model "${model}".`;
    return new AppError(503, 'ai_model_unavailable', message, error);
  }

  const detail = openAiText(error).slice(0, MAX_DETAIL_LENGTH);
  const message = `OpenAI could not process the document: ${detail}`;
  return new AppError(422, 'ai_request_rejected', message, error);
}
