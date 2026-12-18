/** biome-ignore-all lint/suspicious/noUndeclaredEnvVars: standalone Actions script, not a Turborepo task */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const npmRegistry = 'https://registry.npmjs.org';
const githubRegistry = 'https://npm.pkg.github.com';
const repositoryRoot = process.cwd();
const packagesRoot = path.join(repositoryRoot, 'packages');
const dryRun = process.env.MIRROR_DRY_RUN === 'true';
const githubToken = process.env.GITHUB_TOKEN;
const userConfig = process.env.NPM_CONFIG_USERCONFIG;
const publicNpmConfig = process.env.PUBLIC_NPM_CONFIG_USERCONFIG;

if (!githubToken) {
  throw new Error('GITHUB_TOKEN is required for GitHub Packages authentication.');
}
if (!userConfig || !path.isAbsolute(userConfig)) {
  throw new Error('NPM_CONFIG_USERCONFIG must be an isolated absolute path.');
}
if (!publicNpmConfig || !path.isAbsolute(publicNpmConfig)) {
  throw new Error('PUBLIC_NPM_CONFIG_USERCONFIG must be an isolated absolute path.');
}
if (userConfig === publicNpmConfig) {
  throw new Error('GitHub Packages and public npm must use different npm config files.');
}
if (existsSync(userConfig) || existsSync(publicNpmConfig)) {
  throw new Error('Refusing to overwrite an existing npm config.');
}

const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key !== 'NPM_TOKEN' && key !== 'NODE_AUTH_TOKEN'),
);
cleanEnv.NPM_CONFIG_USERCONFIG = publicNpmConfig;
cleanEnv.PNPM_CONFIG_PM_ON_FAIL = 'ignore';
cleanEnv.PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS = 'true';
const githubEnv = { ...cleanEnv, NPM_CONFIG_USERCONFIG: userConfig };

function execute(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    env: cleanEnv,
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}.`);
  }
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    env: cleanEnv,
    encoding: 'utf8',
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed:\n${result.stdout ?? ''}${result.stderr ?? ''}`,
    );
  }
  return result.stdout.trim();
}

function readManifest(manifestPath) {
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

function discoverPublicPackages() {
  return readdirSync(packagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const directory = path.join('packages', entry.name);
      const manifestPath = path.join(repositoryRoot, directory, 'package.json');
      if (!existsSync(manifestPath)) {
        return [];
      }
      const manifest = readManifest(manifestPath);
      if (manifest.private === true) {
        console.log(`Skipping private package: ${manifest.name ?? entry.name}`);
        return [];
      }
      if (!manifest.name || !manifest.version) {
        throw new Error(`${manifestPath} must have a name and version.`);
      }
      return [{ name: manifest.name, version: manifest.version, directory }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function selectTargets(publicPackages) {
  const input = process.env.MIRROR_PACKAGES?.trim();
  if (!input) {
    return publicPackages;
  }

  const parsed = JSON.parse(input);
  if (!Array.isArray(parsed)) {
    throw new Error('MIRROR_PACKAGES must be a JSON array of {name, version} objects.');
  }

  const publicNames = new Map(publicPackages.map((pkg) => [pkg.name, pkg]));
  const selected = new Map();
  for (const target of parsed) {
    if (
      !target ||
      typeof target.name !== 'string' ||
      typeof target.version !== 'string' ||
      !target.version
    ) {
      throw new Error('Every mirror target must have string name and version fields.');
    }
    const publicPackage = publicNames.get(target.name);
    if (!publicPackage) {
      throw new Error(`Refusing private, example, or unknown package: ${target.name}`);
    }
    const key = `${target.name}@${target.version}`;
    if (selected.has(key)) {
      throw new Error(`Duplicate mirror target: ${key}`);
    }
    selected.set(key, {
      name: target.name,
      version: target.version,
      directory: publicPackage.directory,
    });
  }
  return [...selected.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function verifyRemoteRelease(target) {
  const tag = `${target.name}@${target.version}`;
  const ref = `refs/tags/${tag}`;
  let remote;
  try {
    remote = capture('git', ['ls-remote', '--exit-code', '--tags', 'origin', ref, `${ref}^{}`]);
  } catch {
    throw new Error(`Remote release tag not found: ${tag}`);
  }
  const refs = remote
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [object, reference] = line.split('\t');
      return { object, reference };
    });
  const tagObject = refs.find((entry) => entry.reference === ref)?.object;
  const remoteCommit = refs.find((entry) => entry.reference === `${ref}^{}`)?.object ?? tagObject;
  if (!tagObject || !remoteCommit) {
    throw new Error(`Remote release tag not found: ${tag}`);
  }

  execute('git', ['fetch', '--no-tags', '--force', 'origin', `${ref}:${ref}`]);
  const fetchedObject = capture('git', ['rev-parse', ref]);
  if (fetchedObject !== tagObject) {
    throw new Error(`Fetched tag ${tag} does not match origin.`);
  }

  const commit = capture('git', ['rev-parse', `${ref}^{commit}`]);
  if (commit !== remoteCommit) {
    throw new Error(`Release tag ${tag} does not match the remote commit.`);
  }
  const taggedManifest = JSON.parse(
    capture('git', ['show', `${ref}:${target.directory}/package.json`]),
  );
  if (
    taggedManifest.private === true ||
    taggedManifest.name !== target.name ||
    taggedManifest.version !== target.version
  ) {
    throw new Error(`Tag ${tag} does not contain the expected public package manifest.`);
  }

  console.log(`Verified remote release ${tag} at ${commit}.`);
  return { ...target, tag, commit };
}

function verifyNpmRelease(target) {
  const args = [
    'view',
    `${target.name}@${target.version}`,
    'version',
    '--registry',
    npmRegistry,
    '--prefer-online',
  ];
  let lastError;
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const version = capture('npm', args, { env: cleanEnv });
      if (version !== target.version) {
        throw new Error(
          `Unexpected npm response for ${target.name}@${target.version}: ${version || 'empty'}`,
        );
      }
      console.log(`Verified npm release: ${target.name}@${target.version}`);
      return target;
    } catch (error) {
      lastError = error;
      if (attempt < 30) {
        console.log(`Waiting for npm release: ${target.name}@${target.version} (${attempt}/30)`);
        spawnSync('sleep', ['5'], { stdio: 'ignore' });
      }
    }
  }
  throw lastError;
}

function githubPackageExists(target) {
  const result = spawnSync(
    'npm',
    ['view', `${target.name}@${target.version}`, 'version', '--registry', githubRegistry],
    { cwd: repositoryRoot, env: githubEnv, encoding: 'utf8' },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status === 0) {
    const version = result.stdout.trim();
    if (version !== target.version) {
      throw new Error(`Unexpected GitHub Packages response for ${target.name}: ${version}`);
    }
    return true;
  }

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (output.includes('E404') || output.includes('404 Not Found')) {
    return false;
  }
  throw new Error(
    `Could not query GitHub Packages for ${target.name}@${target.version}:\n${output}`,
  );
}

function verifyPublished(target) {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    if (githubPackageExists(target)) {
      console.log(`Verified GitHub Packages: ${target.name}@${target.version}`);
      return;
    }
    if (attempt < 5) {
      spawnSync('sleep', ['2'], { stdio: 'ignore' });
    }
  }
  throw new Error(`Publication not visible in GitHub Packages: ${target.name}@${target.version}`);
}

const publicPackages = discoverPublicPackages();
const targets = selectTargets(publicPackages);
if (targets.length === 0) {
  console.log('No public package versions selected.');
  process.exit(0);
}

mkdirSync(path.dirname(userConfig), { recursive: true });
mkdirSync(path.dirname(publicNpmConfig), { recursive: true });
writeFileSync(publicNpmConfig, '', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
writeFileSync(userConfig, `//npm.pkg.github.com/:_authToken=${githubToken}\n`, {
  encoding: 'utf8',
  flag: 'wx',
  mode: 0o600,
});

const temporaryRoot = mkdtempSync(
  path.join(
    process.env.RUNNER_TEMP || tmpdir(),
    `${path.basename(repositoryRoot)}-github-packages-`,
  ),
);
const worktrees = new Map();
const mirrored = [];
const skipped = [];
const rehearsed = [];

try {
  const releases = targets.map((target) => verifyNpmRelease(verifyRemoteRelease(target)));
  const pending = [];
  for (const release of releases) {
    if (githubPackageExists(release)) {
      console.log(`Skipping existing GitHub Packages version: ${release.name}@${release.version}`);
      skipped.push(`${release.name}@${release.version}`);
    } else {
      pending.push(release);
    }
  }

  for (const release of pending) {
    let worktree = worktrees.get(release.commit);
    if (!worktree) {
      const directory = path.join(temporaryRoot, release.commit);
      worktrees.set(release.commit, directory);
      execute('git', ['worktree', 'add', '--detach', directory, release.commit]);
      worktree = directory;
      execute('pnpm', ['install', '--frozen-lockfile'], { cwd: worktree });
      execute('pnpm', ['test'], { cwd: worktree });
      execute('pnpm', ['build'], { cwd: worktree });
      if (readManifest(path.join(worktree, 'package.json')).scripts?.['smoke:packed']) {
        execute('pnpm', ['smoke:packed'], { cwd: worktree });
      }
    }

    const packageDirectory = path.join(worktree, release.directory);
    const manifest = readManifest(path.join(packageDirectory, 'package.json'));
    if (
      manifest.private === true ||
      manifest.name !== release.name ||
      manifest.version !== release.version
    ) {
      throw new Error(`Checked-out package does not match ${release.tag}.`);
    }

    const publishArgs = [
      'publish',
      '--access',
      'public',
      '--registry',
      githubRegistry,
      '--no-git-checks',
    ];
    if (dryRun) {
      publishArgs.push('--dry-run');
    }
    execute('pnpm', publishArgs, { cwd: packageDirectory, env: githubEnv });

    if (dryRun) {
      rehearsed.push(`${release.name}@${release.version}`);
    } else {
      verifyPublished(release);
      mirrored.push(`${release.name}@${release.version}`);
    }
  }

  if (!dryRun) {
    for (const release of releases) {
      verifyPublished(release);
    }
  }

  const summary = [
    '## GitHub Packages mirror',
    '',
    `- Mirrored: ${mirrored.length > 0 ? mirrored.join(', ') : 'none'}`,
    `- Already present: ${skipped.length > 0 ? skipped.join(', ') : 'none'}`,
    `- Dry-run verified: ${rehearsed.length > 0 ? rehearsed.join(', ') : 'none'}`,
    '',
  ].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
} finally {
  for (const worktree of [...worktrees.values()].reverse()) {
    spawnSync('git', ['worktree', 'remove', '--force', worktree], {
      cwd: repositoryRoot,
      env: cleanEnv,
      stdio: 'ignore',
    });
  }
  rmSync(temporaryRoot, { recursive: true, force: true });
  rmSync(userConfig, { force: true });
  rmSync(publicNpmConfig, { force: true });
}
