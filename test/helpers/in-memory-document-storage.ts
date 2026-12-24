import type { DocumentStorage } from '../../src/storage/document-storage';

type StoredFile = { bytes: Uint8Array; mimeType: string };

export class InMemoryDocumentStorage implements DocumentStorage {
  private files = new Map<string, StoredFile>();

  // What the browser does with the upload URL.
  put(uploadUrl: string, bytes: Uint8Array, mimeType: string) {
    const objectId = uploadUrl.replace('https://storage.test/put/', '');
    this.files.set(objectId, { bytes, mimeType });
  }

  count() {
    return this.files.size;
  }

  createUploadUrl(objectId: string) {
    return 'https://storage.test/put/' + objectId;
  }

  createPreviewUrl(objectId: string) {
    return 'https://storage.test/get/' + objectId;
  }

  async stat(objectId: string) {
    const file = this.files.get(objectId);
    if (!file) return null;
    return { sizeBytes: file.bytes.length, mimeType: file.mimeType };
  }

  async read(objectId: string) {
    const file = this.files.get(objectId);
    if (!file) throw new Error(`no object ${objectId}`);
    return file.bytes;
  }

  async write(objectId: string, bytes: Uint8Array, mimeType: string) {
    this.files.set(objectId, { bytes, mimeType });
  }

  // Test setup: changes a stored file, as someone editing the bucket would.
  replace(objectId: string, bytes: Uint8Array) {
    const file = this.files.get(objectId);
    if (!file) throw new Error(`no object ${objectId}`);
    this.files.set(objectId, { ...file, bytes });
  }

  async delete(objectId: string) {
    this.files.delete(objectId);
  }
}
