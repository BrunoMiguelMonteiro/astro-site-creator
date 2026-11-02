import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Creates a fresh site directory (with src/ and public/) under the OS temp dir.
export async function tempSite(name = 'site') {
  const root = await mkdtemp(join(tmpdir(), 'asc-'));
  const dir = join(root, name);
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'public'), { recursive: true });
  return dir;
}
