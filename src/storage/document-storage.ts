const GCS_ENDPOINT = 'https://storage.googleapis.com';
const URL_LIFETIME_SECONDS = 600;

export type StoredObject = { sizeBytes: number; mimeType: string };

// Services depend on this type, so tests can pass an in-memory fake.
export type DocumentStorage = {
  createUploadUrl(objectId: string, mimeType: string): string;
  createPreviewUrl(objectId: string, filename: string): string;
  stat(objectId: string): Promise<StoredObject | null>;
  read(objectId: string): Promise<Uint8Array>;
  // For files the server makes itself, such as a signed consent.
  write(objectId: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  delete(objectId: string): Promise<void>;
};

// Quotes, control and non-ASCII characters would break the Content-Disposition header.
function toHeaderFilename(filename: string): string {
  let result = '';
  for (const char of filename) {
    const isPrintable = char >= ' ' && char <= '~';
    if (isPrintable && char !== '"' && char !== '\\') result += char;
  }
  return result;
}

// Google Cloud Storage through its S3-compatible API.
export class GcsDocumentStorage implements DocumentStorage {
  private client: Bun.S3Client;

  constructor(bucket: string, accessKeyId: string, secretAccessKey: string) {
    this.client = new Bun.S3Client({
      accessKeyId,
      secretAccessKey,
      bucket,
      endpoint: GCS_ENDPOINT,
      region: 'auto',
    });
  }

  createUploadUrl(objectId: string, mimeType: string) {
    return this.client.presign(objectId, {
      method: 'PUT',
      expiresIn: URL_LIFETIME_SECONDS,
      type: mimeType,
    });
  }

  createPreviewUrl(objectId: string, filename: string) {
    return this.client.presign(objectId, {
      method: 'GET',
      expiresIn: URL_LIFETIME_SECONDS,
      contentDisposition: `inline; filename="${toHeaderFilename(filename)}"`,
    });
  }

  async stat(objectId: string) {
    const exists = await this.client.exists(objectId);
    if (!exists) return null;

    const info = await this.client.stat(objectId);
    return { sizeBytes: info.size, mimeType: info.type };
  }

  read(objectId: string) {
    return this.client.file(objectId).bytes();
  }

  async write(objectId: string, bytes: Uint8Array, mimeType: string) {
    await this.client.write(objectId, bytes, { type: mimeType });
  }

  async delete(objectId: string) {
    // An upload that was never made has no object, and that is fine.
    const exists = await this.client.exists(objectId);
    if (exists) await this.client.delete(objectId);
  }
}
