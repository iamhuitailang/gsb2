// Split the large lookup dataset into small JSON shards under dist/lookup/.
// Parsing the whole ~1.3MB array in one synchronous JSON.parse produces a
// main-thread task well beyond the 75ms budget under 3x CPU throttling, so the
// app fetches these shards separately and yields between them. The original
// src/lookup-data.json stays untouched; only the built output is sharded.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const SHARD_SIZE = Number(process.env.LOOKUP_SHARD_SIZE ?? 1300);

export async function splitLookup() {
  const rows = JSON.parse(await readFile(resolve('src/lookup-data.json'), 'utf8'));
  const outDir = resolve('dist/lookup');
  await mkdir(outDir, { recursive: true });

  const shards = [];
  for (let start = 0; start < rows.length; start += SHARD_SIZE) {
    const index = shards.length;
    const file = `shard-${index}.json`;
    await writeFile(resolve(outDir, file), JSON.stringify(rows.slice(start, start + SHARD_SIZE)));
    shards.push(file);
  }
  await writeFile(resolve(outDir, 'manifest.json'), JSON.stringify({ shards, total: rows.length }));
  console.log(`lookup split: ${rows.length} rows -> ${shards.length} shards (<= ${SHARD_SIZE} rows each)`);
  return { shardCount: shards.length, total: rows.length };
}
