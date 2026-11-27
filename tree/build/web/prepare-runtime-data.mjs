#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultRootDir = resolve(scriptDir, '..', '..');

function parseArguments(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith('--') || index + 1 >= args.length) {
      throw new Error(`invalid runtime-data argument: ${argument}`);
    }
    values.set(argument.slice(2), args[index + 1]);
    index += 1;
  }
  return values;
}

function validateRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || isAbsolute(value) || value.includes('\\')) {
    throw new Error(`runtime-data path must be a non-empty portable relative path: ${value}`);
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    throw new Error(`runtime-data path contains an unsafe segment: ${value}`);
  }
  return value;
}

function assertInside(root, target, label) {
  const pathFromRoot = relative(root, target);
  if (pathFromRoot === '' || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== '..' && !isAbsolute(pathFromRoot))) {
    return;
  }
  throw new Error(`${label} escapes its configured root: ${target}`);
}

async function sha256File(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

export async function prepareRuntimeData(options = {}) {
  const manifestPath = resolve(options.manifestPath || resolve(scriptDir, 'runtime-data', 'c64-shared.json'));
  const sourceRoot = resolve(options.sourceRoot || resolve(defaultRootDir, 'data'));
  const stageDir = resolve(options.stageDir || resolve(defaultRootDir, 'build', 'web', 'out', 'build', 'runtime-data', 'c64-shared'));
  const outputManifestPath = resolve(options.outputManifestPath || `${stageDir}.manifest.json`);
  const definition = JSON.parse(await readFile(manifestPath, 'utf8'));

  if (definition.schemaVersion !== 1 || definition.bundle !== 'c64-shared' || definition.virtualRoot !== '/vice/share/vice') {
    throw new Error('runtime-data manifest does not declare the supported c64-shared schema and virtual root');
  }
  if (!Array.isArray(definition.files) || definition.files.length === 0) {
    throw new Error('runtime-data manifest must contain at least one file');
  }

  const seen = new Set();
  const files = [...definition.files]
    .map((entry) => ({ ...entry, path: validateRelativePath(entry.path) }))
    .sort((left, right) => left.path.localeCompare(right.path, 'en'));

  await rm(stageDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  let totalSize = 0;
  for (const entry of files) {
    if (seen.has(entry.path)) {
      throw new Error(`duplicate runtime-data path: ${entry.path}`);
    }
    seen.add(entry.path);

    const sourcePath = resolve(sourceRoot, ...entry.path.split('/'));
    const destinationPath = resolve(stageDir, ...entry.path.split('/'));
    assertInside(sourceRoot, sourcePath, 'runtime-data source');
    assertInside(stageDir, destinationPath, 'runtime-data destination');

    const sourceStatus = await lstat(sourcePath);
    if (!sourceStatus.isFile() || sourceStatus.isSymbolicLink()) {
      throw new Error(`runtime-data source is not a regular file: ${entry.path}`);
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || sourceStatus.size !== entry.size) {
      throw new Error(`runtime-data size mismatch for ${entry.path}: expected ${entry.size}, received ${sourceStatus.size}`);
    }
    const digest = await sha256File(sourcePath);
    if (!/^[0-9a-f]{64}$/u.test(entry.sha256) || digest !== entry.sha256) {
      throw new Error(`runtime-data SHA-256 mismatch for ${entry.path}: expected ${entry.sha256}, received ${digest}`);
    }

    await mkdir(dirname(destinationPath), { recursive: true });
    await copyFile(sourcePath, destinationPath);
    await utimes(destinationPath, 0, 0);
    totalSize += entry.size;
  }

  const contentSetSha256 = createHash('sha256');
  for (const entry of files) {
    contentSetSha256.update(entry.path);
    contentSetSha256.update('\0');
    contentSetSha256.update(entry.sha256);
    contentSetSha256.update('\0');
  }

  const result = {
    schemaVersion: 1,
    bundle: definition.bundle,
    virtualRoot: definition.virtualRoot,
    fileCount: files.length,
    totalSize,
    contentSetSha256: contentSetSha256.digest('hex'),
    files
  };
  await mkdir(dirname(outputManifestPath), { recursive: true });
  await writeFile(outputManifestPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArguments(process.argv.slice(2));
  const result = await prepareRuntimeData({
    manifestPath: args.get('manifest'),
    sourceRoot: args.get('source-root'),
    stageDir: args.get('stage-dir'),
    outputManifestPath: args.get('output-manifest')
  });
  console.log(`prepared ${result.bundle}: ${result.fileCount} files, ${result.totalSize} bytes, content ${result.contentSetSha256}`);
}
