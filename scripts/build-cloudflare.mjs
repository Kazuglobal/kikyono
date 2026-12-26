import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAndParseConfig } from '@cloudflare/config';
import {
  cleanBuildOutputDir, getWorkerAssetsDir, getWorkerBundleDir, readBuildOutput, writeAssets, writeRootConfig, writeWorkerConfig,
} from '@cloudflare/build-output-utils';
import { securityHeaders } from '../server/headers.mjs';
import { verifyDistribution } from './check-dist.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2] || 'production';
if (!['production', 'bootstrap'].includes(mode)) throw new Error('Unknown deployment mode');
const buildContext = { isPreview: false, mode };
const { config } = await loadAndParseConfig(join(root, 'cloudflare.config.ts'), buildContext);
const worker = config.worker;
const assets = join(root, 'dist');
await verifyDistribution(assets);

// Only the verified Angular output is public. The Worker bundle and secrets never go in dist/.
await cleanBuildOutputDir(root);
await writeRootConfig({ root, buildContext });
await writeAssets({ root, sourceDirectory: assets });

// Static Assets serves HTML, images, JS and CSS without spending Worker requests.
// The routing layer consumes this metadata file and does not publish it.
const rules = ['/*', ...Object.entries(securityHeaders).map(([key, value]) => '  ' + key + ': ' + value)];
if (mode === 'bootstrap') rules.push('  X-Robots-Tag: noindex, nofollow');
// Keep the HTML byte-identical for browser navigations, including on proxied zones.
// The CSP permits only our scripts. Do not inject a third-party analytics beacon.
rules.push('/', '  Cache-Control: public, max-age=0, must-revalidate, no-transform');
for (const file of await readdir(assets)) {
  if (/^(?:main|styles)-[\w-]+\.(?:css|js)$/.test(file)) {
    rules.push('/' + file, '  Cache-Control: public, max-age=31536000, immutable');
  }
}
await writeFile(join(getWorkerAssetsDir(root), '_headers'), rules.join('\n') + '\n');

const bundle = getWorkerBundleDir(root);
await mkdir(bundle, { recursive: true });
const files = [resolve(root, worker.entrypoint), join(root, 'server/contact.mjs'), join(root, 'server/headers.mjs')];
const modules = {};
for (const file of files) {
  await copyFile(file, join(bundle, basename(file)));
  modules[basename(file)] = { type: 'esm' };
}
await writeWorkerConfig({
  root, config: worker, manifest: { type: 'complete', mainModule: basename(worker.entrypoint), modules },
});
await readBuildOutput(root);
console.log('Verified Cloudflare Worker and assets (' + mode + ').');
