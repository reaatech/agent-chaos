// Packed-artifact smoke test: install the real tarballs of the public packages into a
// throwaway consumer and exercise them the way users do (ESM + CJS imports, CLI commands).
// Catches packaging bugs that in-repo tests cannot see (missing files, bad exports).
// Requires a prior `pnpm build`. Run via `pnpm smoke:packed`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await mkdtemp(path.join(tmpdir(), 'agent-chaos-packed-'));
const packages = ['core', 'scenarios', 'cli'].map((name) => `@reaatech/agent-chaos-${name}`);

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', ...options });

try {
  for (const name of packages) {
    run('pnpm', ['--filter', name, 'pack', '--pack-destination', temporary], {
      cwd: root,
      stdio: 'inherit',
    });
  }
  const archives = (await readdir(temporary))
    .filter((file) => file.endsWith('.tgz'))
    .map((file) => path.join(temporary, file));
  assert.equal(archives.length, packages.length, `expected ${packages.length} tarballs`);

  const scenariosArchive = archives.find((file) => file.includes('agent-chaos-scenarios'));
  const scenarioFiles = run('tar', ['-tf', scenariosArchive]).split('\n');
  assert(scenarioFiles.includes('package/dist/schemas/scenario-schema.json'), 'schema missing');
  assert(
    scenarioFiles.includes('package/dist/templates/network-degradation.yaml'),
    'scenario templates missing from tarball',
  );

  const consumer = path.join(temporary, 'consumer');
  await mkdir(consumer);
  await writeFile(
    path.join(consumer, 'package.json'),
    JSON.stringify({ private: true, type: 'module' }),
  );
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...archives], {
    cwd: consumer,
    stdio: 'inherit',
  });

  // ESM: the core API Postmill uses, plus the scenario validator.
  await writeFile(
    path.join(consumer, 'esm.mjs'),
    `import assert from 'node:assert/strict';
import { createChaosEngine, createStandardInjectors, TimeoutInjector } from '@reaatech/agent-chaos-core';
import { SchemaValidator } from '@reaatech/agent-chaos-scenarios';
const injectors = createStandardInjectors({ probability: 0.5 });
assert(injectors.some((i) => i instanceof TimeoutInjector));
assert(createChaosEngine({ mode: 'passthrough' }));
assert(new TimeoutInjector({ timeoutMs: 5000 }));
assert(typeof new SchemaValidator().validateFile === 'function');
console.log('esm ok');
`,
  );
  run('node', ['esm.mjs'], { cwd: consumer, stdio: 'inherit' });

  // CJS: both dual-format packages must load through require().
  await writeFile(
    path.join(consumer, 'cjs.cjs'),
    `const assert = require('node:assert/strict');
const core = require('@reaatech/agent-chaos-core');
const scenarios = require('@reaatech/agent-chaos-scenarios');
assert.equal(typeof core.createChaosEngine, 'function');
assert.equal(typeof scenarios.SchemaValidator, 'function');
console.log('cjs ok');
`,
  );
  run('node', ['cjs.cjs'], { cwd: consumer, stdio: 'inherit' });

  // CLI: version, generate a template from the installed scenarios package, validate it.
  const bin = path.join(consumer, 'node_modules', '.bin', 'agent-chaos');
  const { version } = JSON.parse(
    await readFile(path.join(root, 'packages/cli/package.json'), 'utf8'),
  );
  assert.equal(run(bin, ['--version'], { cwd: consumer }).trim(), version);
  run(bin, ['generate', 'network-degradation', '--output', 'out'], { cwd: consumer });
  const generated = path.join(consumer, 'out', 'network-degradation.yaml');
  assert((await readFile(generated, 'utf8')).length > 0, 'generated template is empty');
  assert.match(run(bin, ['validate', generated], { cwd: consumer }), /valid/);
  console.log('cli ok');

  console.log('Packed packages verified.');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
