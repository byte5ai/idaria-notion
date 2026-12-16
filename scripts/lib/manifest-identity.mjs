/**
 * manifest-identity.mjs — read and write scalar fields of the top-level
 * `identity:` block of manifest.yaml as text.
 *
 * The manifest is edited as text and not through a YAML parser, so comments,
 * quoting, alignment and line endings stay exactly as the author wrote them.
 * Only block style is understood (`identity:` on its own line, one field per
 * line); a flow mapping (`identity: { id: … }`) is reported as not found.
 */

/** `identity:` alone on a line, with an optional comment. */
const IDENTITY_HEADER = /^identity:[ \t]*(?:#.*)?\r?$/;
const BLANK_OR_COMMENT = /^[ \t]*(?:#.*)?\r?$/;

/**
 * Finds the line of a direct child `<field>:` of the `identity:` block.
 *
 * @param {string[]} lines manifest split at "\n"
 * @param {string} field
 * @returns {{ index: number, match: RegExpMatchArray } | undefined}
 */
function findIdentityField(lines, field) {
  const start = lines.findIndex((line) => IDENTITY_HEADER.test(line));
  if (start === -1) return undefined;
  // indent, key, spaces, quote, value, same quote, rest (spaces + comment), CR
  const fieldLine = new RegExp(`^([ \\t]+)(${field}:)([ \\t]*)(["']?)([^"'#\\r\\n]*?)\\4([ \\t]*(?:#.*?)?)(\\r?)$`);
  let childIndent;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (BLANK_OR_COMMENT.test(line)) continue;
    const indent = line.match(/^[ \t]*/)[0];
    if (indent.length === 0) break; // next top-level key: the block is over
    childIndent ??= indent;
    if (indent !== childIndent) continue; // nested deeper, e.g. inside `description:`
    const match = line.match(fieldLine);
    if (match) return { index, match };
  }
  return undefined;
}

/**
 * @param {string} manifestText raw manifest.yaml
 * @param {'id' | 'version' | 'kind' | 'name'} field
 * @returns {string | undefined} the value without quotes, or undefined when the field is missing
 */
export function readIdentityField(manifestText, field) {
  const found = findIdentityField(manifestText.split('\n'), field);
  const value = found?.match[5].trim();
  return value ? value : undefined;
}

/**
 * Returns the manifest with `identity.version` set to `version`. Quote style,
 * a trailing comment and its column are kept.
 *
 * @param {string} manifestText raw manifest.yaml
 * @param {string} version
 * @returns {string}
 */
export function setIdentityVersion(manifestText, version) {
  const lines = manifestText.split('\n');
  const found = findIdentityField(lines, 'version');
  if (!found || !found.match[5].trim()) {
    throw new Error('manifest.yaml: identity.version not found (expected a `version:` line inside the top-level `identity:` block)');
  }
  const [, indent, key, gap, quote, oldValue, rest, cr] = found.match;
  let tail = rest;
  const comment = rest.match(/^([ \t]+)(#.*)$/);
  if (comment && !comment[1].includes('\t')) {
    // Keep an aligned comment in its column when the version changes length.
    const spaces = Math.max(1, comment[1].length + oldValue.length - version.length);
    tail = `${' '.repeat(spaces)}${comment[2]}`;
  }
  lines[found.index] = `${indent}${key}${gap}${quote}${version}${quote}${tail}${cr}`;
  return lines.join('\n');
}

/**
 * Throws unless package.json and manifest.yaml name the same plugin in the
 * same version. The host refuses a ZIP where they differ
 * (`package.id_mismatch`, `package.version_mismatch`).
 *
 * @param {{ name?: string, version?: string }} pkg parsed package.json
 * @param {string} manifestText raw manifest.yaml
 */
export function assertIdentityMatchesPackage(pkg, manifestText) {
  const id = readIdentityField(manifestText, 'id');
  const version = readIdentityField(manifestText, 'version');
  if (id !== pkg.name) {
    throw new Error(`identity.id in manifest.yaml is ${JSON.stringify(id)}, but "name" in package.json is ${JSON.stringify(pkg.name)}. They must be equal.`);
  }
  if (version !== pkg.version) {
    throw new Error(
      `identity.version in manifest.yaml is ${JSON.stringify(version)}, but "version" in package.json is ${JSON.stringify(pkg.version)}. ` +
        'They must be equal; `npm version <patch|minor|major>` keeps them in step.',
    );
  }
}
