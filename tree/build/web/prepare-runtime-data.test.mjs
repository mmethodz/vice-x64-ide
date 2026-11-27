import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { prepareRuntimeData } from './prepare-runtime-data.mjs';

const webDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(webDir, '..', '..');
const sourceRoot = resolve(rootDir, 'data');
const manifestPath = resolve(webDir, 'runtime-data', 'c64-shared.json');

test('C64 shared runtime data is minimal, validated, and deterministic', async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'vice-web-runtime-data-'));
  try {
    const firstManifest = join(temporaryRoot, 'first.json');
    const secondManifest = join(temporaryRoot, 'second.json');
    const first = await prepareRuntimeData({
      manifestPath,
      sourceRoot,
      stageDir: join(temporaryRoot, 'first'),
      outputManifestPath: firstManifest
    });
    const second = await prepareRuntimeData({
      manifestPath,
      sourceRoot,
      stageDir: join(temporaryRoot, 'second'),
      outputManifestPath: secondManifest
    });

    assert.equal(first.fileCount, 17);
    assert.equal(first.totalSize, 254041);
    assert.equal(first.contentSetSha256, second.contentSetSha256);
    assert.deepEqual(first.files.map((entry) => entry.path.split('/')[0]), [
      'C64', 'C64', 'C64',
      'DRIVES', 'DRIVES', 'DRIVES', 'DRIVES', 'DRIVES', 'DRIVES',
      'DRIVES', 'DRIVES', 'DRIVES', 'DRIVES', 'DRIVES', 'DRIVES',
      'PRINTER', 'PRINTER'
    ]);
    assert.deepEqual(first.files.filter(entry => entry.path.startsWith('PRINTER/')).map(({ path, size }) => ({ path, size })), [
      { path: 'PRINTER/mps803-D7811G-111-U32053A.bin', size: 4096 },
      { path: 'PRINTER/mps803.vpl', size: 89 }
    ]);
    for (const file of first.files.filter(entry => entry.path.startsWith('PRINTER/'))) {
      assert.deepEqual(await readFile(join(temporaryRoot, 'first', file.path)), await readFile(join(sourceRoot, file.path)));
    }
    assert.equal(await readFile(firstManifest, 'utf8'), await readFile(secondManifest, 'utf8'));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test('runtime-data preparation rejects path traversal', async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'vice-web-runtime-data-invalid-'));
  try {
    const invalidManifestPath = join(temporaryRoot, 'invalid.json');
    await writeFile(invalidManifestPath, JSON.stringify({
      schemaVersion: 1,
      bundle: 'c64-shared',
      virtualRoot: '/vice/share/vice',
      files: [{ path: '../configure', size: 0, sha256: '0'.repeat(64) }]
    }));
    await assert.rejects(
      prepareRuntimeData({
        manifestPath: invalidManifestPath,
        sourceRoot,
        stageDir: join(temporaryRoot, 'stage')
      }),
      /unsafe segment/u
    );
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
