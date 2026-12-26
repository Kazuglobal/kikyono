import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAndParseConfig } from '@cloudflare/config';
import {
  cleanBuildOutputDir, getWorkerBundleDir, readBuildOutput, writeRootConfig, writeWorkerConfig,
} from '@cloudflare/build-output-utils';
import { verifyDistribution } from './check-dist.mjs';
import { securityHeaders } from '../server/headers.mjs';

const root = fileURLToPath(new URL('../monitor/', import.meta.url));
const dist = join(root, '../dist');
const mode = process.argv[2] ?? 'production';
if (!['production', 'observe'].includes(mode)) throw Error('Unknown monitoring mode');
const buildContext = { isPreview: false, mode };
const { config: { worker } } = await loadAndParseConfig(join(root, 'cloudflare.config.ts'), buildContext);
await verifyDistribution(dist);

// Pin independently built bytes, never whatever happens to be served on first use.
const release = { headers: securityHeaders, critical: [], other: [], observe: mode === 'observe' };
const paths = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter(file => file.isFile())
  .map(file => relative(dist, join(file.parentPath, file.name)).split(sep).join('/')).sort();
for (const path of paths) {
  const bytes = await readFile(join(dist, path));
  const item = { path: '/' + path, size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') };
  if (path === 'index.html') release.home = { ...item, path: '/' };
  else if (/\.(js|css)$/.test(path)) release.critical.push(item);
  else release.other.push(item);
}
if (!release.home || !release.critical.length || !release.other.length) throw Error('Incomplete distribution');
await cleanBuildOutputDir(root);
await writeRootConfig({ root, buildContext });
const bundle = getWorkerBundleDir(root);
await mkdir(bundle, { recursive: true });
const modules = { 'release.mjs': { type: 'esm' } };
await writeFile(join(bundle, 'release.mjs'), 'export default ' + JSON.stringify(release) + ';\n');
for (const file of ['worker.mjs', 'checks.mjs', 'status.mjs']) {
  await copyFile(join(root, file), join(bundle, file));
  modules[file] = { type: 'esm' };
}
await writeWorkerConfig({ root, config: worker, manifest: { type: 'complete', mainModule: 'worker.mjs', modules } });
await readBuildOutput(root);
console.log('Verified private monitor (' + mode + ') with ' + paths.length + ' file digests.');
