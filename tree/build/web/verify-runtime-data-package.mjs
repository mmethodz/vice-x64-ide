#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));

function parseArguments(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith('--') || index + 1 >= args.length) {
      throw new Error(`invalid runtime-data verification argument: ${argument}`);
    }
    values.set(argument.slice(2), args[index + 1]);
    index += 1;
  }
  return values;
}

function extractLoaderMetadata(source, executable) {
  const sizeMatch = source.match(/remote_package_size:(\d+)/u);
  if (!sizeMatch) {
    throw new Error(`${executable} loader does not contain an Emscripten remote package size`);
  }
  const files = [...source.matchAll(/filename:"([^"]+)",start:(\d+),end:(\d+)/gu)]
    .map((match) => ({ path: match[1], start: Number(match[2]), end: Number(match[3]) }));
  if (files.length === 0) {
    throw new Error(`${executable} loader does not contain an Emscripten preload manifest`);
  }
  return { size: Number(sizeMatch[1]), files };
}

export async function verifyRuntimeDataPackage(options = {}) {
  const artifactsDir = resolve(options.artifactsDir || resolve(scriptDir, 'out', 'build', 'src'));
  const manifestPath = resolve(options.manifestPath || resolve(scriptDir, 'out', 'c64-shared-data-manifest.json'));
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const expectedPaths = manifest.files.map((entry) => `${manifest.virtualRoot}/${entry.path}`);
  const dataFiles = [];
  const loaders = {};

  for (const executable of ['x64sc', 'vsid']) {
    const loaderSource = await readFile(resolve(artifactsDir, `${executable}.js`), 'utf8');
    const data = await readFile(resolve(artifactsDir, `${executable}.data`));
    const metadata = extractLoaderMetadata(loaderSource, executable);

    if (metadata.size !== manifest.totalSize || data.byteLength !== manifest.totalSize) {
      throw new Error(`${executable} data size mismatch: loader=${metadata.size}, file=${data.byteLength}, expected=${manifest.totalSize}`);
    }
    if (metadata.files.length !== manifest.fileCount || metadata.files.length !== expectedPaths.length) {
      throw new Error(`${executable} preload count mismatch: ${metadata.files.length} != ${manifest.fileCount}`);
    }
    metadata.files.forEach((file, index) => {
      const expected = manifest.files[index];
      if (file.path !== expectedPaths[index]) {
        throw new Error(`${executable} preload path mismatch at ${index}: ${file.path} != ${expectedPaths[index]}`);
      }
      if (file.end - file.start !== expected.size) {
        throw new Error(`${executable} preload span mismatch for ${file.path}`);
      }
      if (index === 0 ? file.start !== 0 : file.start !== metadata.files[index - 1].end) {
        throw new Error(`${executable} preload offsets are not contiguous at ${file.path}`);
      }
    });
    if (metadata.files.at(-1).end !== manifest.totalSize) {
      throw new Error(`${executable} final preload offset does not equal package size`);
    }

    loaders[executable] = metadata;
    dataFiles.push(data);
  }

  if (!dataFiles[0].equals(dataFiles[1])) {
    throw new Error('x64sc.data and vsid.data are not byte-identical');
  }

  return {
    fileCount: manifest.fileCount,
    totalSize: manifest.totalSize,
    sha256: createHash('sha256').update(dataFiles[0]).digest('hex'),
    loaders
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArguments(process.argv.slice(2));
  const result = await verifyRuntimeDataPackage({
    artifactsDir: args.get('artifacts-dir'),
    manifestPath: args.get('manifest')
  });
  console.log(`verified shared runtime data: ${result.fileCount} files, ${result.totalSize} bytes, SHA-256 ${result.sha256}`);
}
