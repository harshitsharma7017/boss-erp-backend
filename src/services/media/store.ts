export interface MediaStore {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  /** Public URL for a stored key. The key itself never leaves the API. */
  publicUrl(key: string): string;
}
