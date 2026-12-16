#!/usr/bin/env node
/**
 * sync-manifest-version.mjs — keeps the plugin's manifest.yaml in step with
 * `npm version`.
 *
 * Wired in package.json as the `version` script (and with `--check` as
 * `preversion`). `npm version <patch|minor|major|x.y.z>` first writes the new
 * version into package.json, then runs this script, then commits and tags.
 * The script writes the same version into `identity.version` of the plugin's
 * manifest.yaml and stages the file, so the tag commit carries both.
 *
 * Which plugin it updates, seen from the directory `npm version` runs in:
 *
 *   1. the directories given as arguments, if any
 *        node scripts/sync-manifest-version.mjs examples/tool-plugin
 *   2. else this directory, when it has a manifest.yaml (plugin at the root)
 *   3. else every npm workspace that has a manifest.yaml (this template)
 *
 * In cases 1 and 3 the plugin has its own package.json; it gets the version
 * too, and so does its entry in the root package-lock.json.
 *
 * One repository releases one plugin: the tag `v1.2.3` names one version, and
 * the release workflow expects one ZIP. With more than one plugin found the
 * script stops and tells you to remove the ones you do not ship or to name
 * the plugin directory as an argument.
 *
 * `--check` changes nothing. It runs as `preversion`, before npm touches
 * package.json, so a problem stops `npm version` while the tree is clean.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { readIdentityField, setIdentityVersion } from './lib/manifest-identity.mjs';

const root = process.cwd();
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const givenDirs = args.filter((arg) => !arg.startsWith('--'));

function fail(message) {
  console.error(`sync-manifest-version: ${message}`);
  process.exit(1);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** JSON with the file's own indentation and final newline. */
function writeJson(path, data) {
  const before = readFileSync(path, 'utf8');
  const indent = before.match(/^[{[]\r?\n([ \t]+)/)?.[1] ?? '  ';
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const text = JSON.stringify(data, null, indent).replace(/\n/g, eol) + (/\n$/.test(before) ? eol : '');
  if (text !== before) writeFileSync(path, text);
}

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();
const hasManifest = (dir) => existsSync(join(dir, 'manifest.yaml'));

/** Directories of the npm workspaces: literal paths and `dir/*` patterns. */
function workspaceDirs(pkg) {
  const patterns = Array.isArray(pkg.workspaces) ? pkg.workspaces : (pkg.workspaces?.packages ?? []);
  const dirs = [];
  for (const pattern of patterns) {
    if (pattern.endsWith('/*')) {
      const parent = join(root, pattern.slice(0, -2));
      if (!isDir(parent)) continue;
      for (const name of readdirSync(parent).sort()) {
        if (isDir(join(parent, name))) dirs.push(join(parent, name));
      }
    } else if (!pattern.includes('*') && isDir(join(root, pattern))) {
      dirs.push(join(root, pattern));
    }
  }
  return dirs;
}

const rootPkgPath = join(root, 'package.json');
if (!existsSync(rootPkgPath)) fail('no package.json in the current directory; run it through `npm version`.');
const rootPkg = readJson(rootPkgPath);
const version = rootPkg.version;
if (typeof version !== 'string' || !version) fail('package.json has no "version".');

let pluginDirs;
if (givenDirs.length > 0) {
  pluginDirs = givenDirs.map((dir) => resolve(root, dir));
  for (const dir of pluginDirs) {
    if (!hasManifest(dir)) fail(`no manifest.yaml in ${relative(root, dir) || '.'}.`);
  }
} else if (hasManifest(root)) {
  pluginDirs = [root];
} else {
  pluginDirs = workspaceDirs(rootPkg).filter(hasManifest);
}

const shown = (dir) => relative(root, dir) || '.';
if (pluginDirs.length === 0) {
  fail('no manifest.yaml found, neither next to package.json nor in an npm workspace. Name the plugin directory as an argument.');
}
if (pluginDirs.length > 1 && givenDirs.length === 0) {
  fail(
    `found ${pluginDirs.length} plugins (${pluginDirs.map(shown).join(', ')}). One repository releases one plugin. ` +
      'Remove the plugins you do not ship, or name the one to release in the "version" and "preversion" scripts ' +
      '(node scripts/sync-manifest-version.mjs <dir>). To change only this package.json, run npm version with --ignore-scripts.',
  );
}

const changed = [];
for (const dir of pluginDirs) {
  const manifestPath = join(dir, 'manifest.yaml');
  const manifest = readFileSync(manifestPath, 'utf8');
  const current = readIdentityField(manifest, 'version');
  if (current === undefined) {
    fail(`${shown(dir)}/manifest.yaml: identity.version not found (expected a \`version:\` line inside the top-level \`identity:\` block).`);
  }
  if (dir !== root && !existsSync(join(dir, 'package.json'))) fail(`no package.json in ${shown(dir)}.`);
  if (checkOnly) continue;

  const next = setIdentityVersion(manifest, version);
  if (next !== manifest) writeFileSync(manifestPath, next);
  changed.push(manifestPath);

  if (dir !== root) {
    const pkgPath = join(dir, 'package.json');
    const pkg = readJson(pkgPath);
    pkg.version = version;
    writeJson(pkgPath, pkg);
    changed.push(pkgPath);

    // The root lockfile records each workspace's version.
    const lockPath = join(root, 'package-lock.json');
    if (existsSync(lockPath)) {
      const lock = readJson(lockPath);
      const entry = lock.packages?.[relative(root, dir).split('\\').join('/')];
      if (entry && 'version' in entry) {
        entry.version = version;
        writeJson(lockPath, lock);
        changed.push(lockPath);
      }
    }
  }
  console.log(`✓ ${shown(dir)}/manifest.yaml: identity.version ${current} → ${version}`);
}

if (checkOnly) {
  console.log(`✓ npm version will update ${pluginDirs.map((dir) => `${shown(dir)}/manifest.yaml`).join(', ')}`);
  process.exit(0);
}

// Stage the files so the commit `npm version` creates contains them. Outside
// a git work tree there is nothing to stage.
const inGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, encoding: 'utf8' });
if (inGit.status === 0 && inGit.stdout.trim() === 'true') {
  const add = spawnSync('git', ['add', '--', ...new Set(changed)], { cwd: root, stdio: 'inherit' });
  if (add.status !== 0) fail('git add failed.');
}
