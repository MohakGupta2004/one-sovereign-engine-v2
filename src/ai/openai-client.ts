import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import type { ResponseInputContent } from 'openai/resources/responses/responses';
import type { z } from 'zod';

export type Usage = { input_tokens: number; output_tokens: number; cached_input_tokens?: number };

export type AiResult<T> = { data: T; usage: Usage };

export type ImageDetail = 'auto' | 'low' | 'high';

// Services depend on this type, so tests can pass a fake instead of OpenAiClient.
export type AiClient = {
  parseText<S extends z.ZodObject>(
    model: string,
    system: string,
    text: string,
    schema: S,
  ): Promise<AiResult<z.infer<S>>>;
  parseImages<S extends z.ZodObject>(
    model: string,
    system: string,
    prompt: string,
    pngImages: Uint8Array[],
    detail: ImageDetail,
    schema: S,
  ): Promise<AiResult<z.infer<S>>>;
  parseFile<S extends z.ZodObject>(
    model: string,
    system: string,
    prompt: string,
    file: { bytes: Uint8Array; filename: string; mimeType: string },
    schema: S,
  ): Promise<AiResult<z.infer<S>>>;
};

// Every call returns JSON matching the given zod schema.
export class OpenAiClient implements AiClient {
  private openai: OpenAI;

  constructor(apiKey: string) {
    this.openai = new OpenAI({ apiKey });
  }

  async parseText<S extends z.ZodObject>(model: string, system: string, text: string, schema: S) {
    const content: ResponseInputContent[] = [{ type: 'input_text', text }];
    return this.parse(model, system, content, schema);
  }

  async parseImages<S extends z.ZodObject>(
    model: string,
    system: string,
    prompt: string,
    pngImages: Uint8Array[],
    detail: ImageDetail,
    schema: S,
  ) {
    const content: ResponseInputContent[] = [];
    for (const image of pngImages) {
      const base64 = Buffer.from(image).toString('base64');
      content.push({ type: 'input_image', image_url: `data:image/png;base64,${base64}`, detail });
    }
    content.push({ type: 'input_text', text: prompt });
    return this.parse(model, system, content, schema);
  }

  async parseFile<S extends z.ZodObject>(
    model: string,
    system: string,
    prompt: string,
    file: { bytes: Uint8Array; filename: string; mimeType: string },
    schema: S,
  ) {
    const base64 = Buffer.from(file.bytes).toString('base64');
    const content: ResponseInputContent[] = [
      {
        type: 'input_file',
        filename: file.filename,
        file_data: `data:${file.mimeType};base64,${base64}`,
      },
      { type: 'input_text', text: prompt },
    ];
    return this.parse(model, system, content, schema);
  }

  private async parse<S extends z.ZodObject>(
    model: string,
    system: string,
    content: ResponseInputContent[],
    schema: S,
  ): Promise<AiResult<z.infer<S>>> {
    const response = await this.openai.responses.parse({
      model,
      input: [
        { role: 'system', content: system },
        { role: 'user', content },
      ],
      text: { format: zodTextFormat(schema, 'result') },
    });

    if (!response.output_parsed) throw new Error('model returned no parsed output');
    const usage = {
      input_tokens: response.usage?.input_tokens || 0,
      output_tokens: response.usage?.output_tokens || 0,
      cached_input_tokens: response.usage?.input_tokens_details?.cached_tokens || 0,
    };
    return { data: response.output_parsed as z.infer<S>, usage };
  }
}
