import { mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MediaStore } from './store';

export class LocalDiskMediaStore implements MediaStore {
  private readonly root: string;

  constructor(
    dir: string,
    private readonly publicBase: string,
  ) {
    this.root = path.resolve(dir);
  }

  get rootDir(): string {
    return this.root;
  }

  private resolve(key: string): string {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error('Invalid media key');
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    const full = this.resolve(key);
    try {
      await unlink(full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    try {
      await rmdir(path.dirname(full)); // the per-upload folder, once its last variant is gone
    } catch {
      /* not empty or already gone */
    }
  }

  publicUrl(key: string): string {
    return `${this.publicBase}/${key}`;
  }
}
