/** Shared settings for the local test tools (npm run local / npm run sim -- --save). */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCAL_PORT = Number(process.env.PORT ?? 8787);
export const LOCAL_BASE_URL = `http://localhost:${LOCAL_PORT}`;

/** The local test database (ignored by git). */
export const LOCAL_DB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.local', 'local.sqlite');

export function ensureLocalDir(): void {
  mkdirSync(dirname(LOCAL_DB), { recursive: true });
}

/** A random made-up caller number in the 555-01XX range (reserved for fiction). */
export function randomFakeCaller(): string {
  const areas = ['713', '281', '832', '346'];
  const area = areas[Math.floor(Math.random() * areas.length)]!;
  return `+1${area}55501${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
}
