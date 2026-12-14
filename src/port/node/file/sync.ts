// ── flushing a file or a rename to disk ─────────────────────────────────────

import { open } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Flush a file's bytes to disk before it takes the place of another. */
export async function syncFile(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Flush the directory entry a rename changed, where the filesystem allows it. */
export async function syncDir(path: string): Promise<void> {
  try {
    const dir = await open(dirname(path), 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } catch {
    // Some filesystems refuse a directory sync; the rename itself is still atomic.
  }
}
