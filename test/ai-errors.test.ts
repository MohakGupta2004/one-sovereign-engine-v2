import { describe, expect, it } from 'bun:test';
import { APIConnectionError, APIConnectionTimeoutError, APIError } from 'openai';
import pino from 'pino';
import { z } from 'zod';

import { fromOpenAiError } from '../src/ai/ai.errors';
import { OpenAiClient } from '../src/ai/openai-client';
import { AppError } from '../src/errors/app-error';

const MODEL = 'test-model';
const schema = z.object({ total: z.number() });

function apiError(status: number, code: string | null, message = 'OpenAI says no.') {
  return APIError.generate(status, { error: { message, code } }, undefined, new Headers());
}

function mapped(error: unknown) {
  return fromOpenAiError(error, MODEL) as AppError;
}

// A real OpenAiClient whose HTTP calls all get this answer.
function clientAnswering(status: number, body: unknown) {
  return new OpenAiClient('test-key', async () => {
    return Response.json(body, { status, headers: { 'x-should-retry': 'false' } });
  });
}

function responseBody(status: string, content: unknown) {
  return {
    id: 'resp_1',
    object: 'response',
    status,
    output: [{ type: 'message', id: 'msg_1', role: 'assistant', content: [content] }],
  };
}

function textContent(text: string) {
  return { type: 'output_text', text, annotations: [] };
}

async function readError(client: OpenAiClient) {
  try {
    await client.parseText(MODEL, 'system', 'text', schema);
  } catch (error) {
    return error as AppError;
  }
  throw new Error('the call did not fail');
}

describe('fromOpenAiError', () => {
  it('gives each API failure its code', () => {
    const cases = [
      { error: apiError(429, 'insufficient_quota'), status: 503, code: 'ai_quota_exceeded' },
      { error: apiError(429, 'rate_limit_exceeded'), status: 503, code: 'ai_busy' },
      { error: apiError(500, null), status: 503, code: 'ai_busy' },
      { error: apiError(403, null), status: 503, code: 'ai_model_unavailable' },
      { error: apiError(404, 'model_not_found'), status: 503, code: 'ai_model_unavailable' },
      { error: apiError(400, null), status: 422, code: 'ai_request_rejected' },
      { error: apiError(413, null), status: 422, code: 'ai_request_rejected' },
      { error: apiError(409, null), status: 422, code: 'ai_request_rejected' },
      { error: new APIConnectionError({}), status: 503, code: 'ai_unreachable' },
      { error: new APIConnectionTimeoutError(), status: 503, code: 'ai_unreachable' },
    ];

    for (const testCase of cases) {
      const result = mapped(testCase.error);
      expect(result.code).toBe(testCase.code);
      expect(result.status).toBe(testCase.status);
      expect(result.cause).toBe(testCase.error);
    }
  });

  it("adds OpenAI's own text, cut to 300 characters", () => {
    const result = mapped(apiError(400, null, 'x'.repeat(400)));
    expect(result.message).toBe(`OpenAI could not process the document: ${'x'.repeat(300)}`);
  });

  it('returns other errors unchanged', () => {
    const error = new Error('a bug');
    expect(fromOpenAiError(error, MODEL)).toBe(error);
  });
});

describe('OpenAiClient errors', () => {
  it('keeps the 401 text out of the message and the log', async () => {
    const message = 'Incorrect API key provided: sk-proj-****WXYZ.';
    const client = clientAnswering(401, { error: { message, code: 'invalid_api_key' } });
    const error = await readError(client);

    let log = '';
    const logger = pino({}, { write: (line: string) => (log += line) });
    logger.error({ err: error }, 'pipeline step failed');

    expect(error.code).toBe('ai_key_invalid');
    expect(error.message).not.toContain('WXYZ');
    expect(log).toContain('invalid_api_key');
    expect(log).not.toContain('WXYZ');
  });

  it('reports a refusal', async () => {
    const content = { type: 'refusal', refusal: 'I cannot help with that.' };
    const error = await readError(clientAnswering(200, responseBody('completed', content)));

    expect(error.code).toBe('ai_refused');
    expect(error.message).toBe('The AI refused to read the document: I cannot help with that.');
  });

  it('reports a cut-off answer as incomplete, not invalid', async () => {
    const body = responseBody('incomplete', textContent('{"total": 1'));
    const details = { incomplete_details: { reason: 'max_output_tokens' } };
    const error = await readError(clientAnswering(200, { ...body, ...details }));

    expect(error.code).toBe('ai_answer_incomplete');
    expect((error.cause as Error).message).toContain('max_output_tokens');
  });

  it('keeps the reason of a failed response for the log', async () => {
    const body = {
      ...responseBody('failed', textContent('')),
      output: [],
      error: { code: 'server_error', message: 'The model broke.' },
    };
    const error = await readError(clientAnswering(200, body));

    expect(error.code).toBe('ai_answer_invalid');
    expect((error.cause as Error).message).toContain('server_error');
  });

  it('reports an answer that is not JSON, misses the schema or is empty', async () => {
    for (const text of ['{"total": 1', '{"total": "many"}', '']) {
      const body = responseBody('completed', textContent(text));
      const error = await readError(clientAnswering(200, body));

      expect(error.code).toBe('ai_answer_invalid');
    }
  });
});
