import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const ngBin = resolve(root, 'node_modules/@angular/cli/bin/ng.js');

const env = { ...process.env };

if (process.platform === 'win32') {
  env.SystemRoot ||= 'C:\\Windows';
  env.windir ||= env.SystemRoot;
}

const child = spawn(process.execPath, [ngBin, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: false,
});

const [code, signal] = await once(child, 'exit');
if (signal) {
  process.kill(process.pid, signal);
} else if (code !== 0) {
  process.exitCode = code ?? 1;
} else if (process.argv[2] === 'build') {
  // npm skips lifecycle hooks under ignore-scripts. Check the actual production output here.
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: { configuration: { type: 'string', short: 'c' }, 'output-path': { type: 'string' } },
    strict: false,
  });
  const build = JSON.parse(readFileSync(resolve(root, 'angular.json'), 'utf8')).projects.app.architect.build;
  const configuration = values.configuration ?? build.defaultConfiguration;
  if (configuration !== 'development') {
    const output = values['output-path'] ?? build.configurations[configuration]?.outputPath ?? build.options.outputPath;
    const target = typeof output === 'string'
      ? resolve(root, output, 'browser')
      : resolve(root, output.base, output.browser ?? 'browser');
    const { verifyDistribution } = await import('./check-dist.mjs');
    await verifyDistribution(target);
  }
}
