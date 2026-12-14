import { appendFile, readFile, writeFile } from 'node:fs/promises';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const args = process.argv.slice(2);
let tag = process.env.GITHUB_REF_NAME ?? '';
let notesOut;

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--notes-out') {
    notesOut = args[i + 1];
    if (!notesOut) throw new Error('Missing path after --notes-out.');
    i += 1;
  } else if (!args[i].startsWith('-')) {
    tag = args[i];
  } else {
    throw new Error(`Unknown option: ${args[i]}`);
  }
}

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const version = manifest.version;
const match = SEMVER.exec(version);
if (!match) {
  throw new Error(`package.json version must be strict semver (X.Y.Z or X.Y.Z-prerelease), got "${version}".`);
}

const expectedTag = `v${version}`;
if (tag !== expectedTag) {
  throw new Error(`Release tag must be "${expectedTag}", got "${tag}".`);
}

const prerelease = match[4];
const isPrerelease = Boolean(prerelease);
const leadingId = prerelease?.split('.')[0]?.toLowerCase();
const distTag = !isPrerelease
  ? 'latest'
  : (leadingId && /^[a-z][a-z0-9-]*$/.test(leadingId) && leadingId !== 'latest' ? leadingId : 'next');

const changelog = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const headingPattern = new RegExp(`^## \\[${escapedVersion}\\] - (\\d{4}-\\d{2}-\\d{2})\\r?$`, 'm');
const headingMatch = headingPattern.exec(changelog);
if (!headingMatch) {
  throw new Error(
    `CHANGELOG.md must contain a dated heading "## [${version}] - YYYY-MM-DD" before publishing ${expectedTag}.`,
  );
}

const sectionStart = headingMatch.index + headingMatch[0].length;
const nextHeadingOffset = changelog.slice(sectionStart).search(/\r?\n## \[/);
const notes = (nextHeadingOffset === -1
  ? changelog.slice(sectionStart)
  : changelog.slice(sectionStart, sectionStart + nextHeadingOffset)).trim();

if (!notes) {
  throw new Error(`CHANGELOG.md section for ${version} must not be empty.`);
}

const tarballName = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;

if (notesOut) {
  await writeFile(notesOut, `${notes}\n`, 'utf8');
}

if (process.env.GITHUB_OUTPUT) {
  await appendFile(
    process.env.GITHUB_OUTPUT,
    [
      `version=${version}`,
      `tarball=${tarballName}`,
      `dist_tag=${distTag}`,
      `is_prerelease=${isPrerelease}`,
    ].join('\n') + '\n',
    'utf8',
  );
}

console.log(`Verified release ${expectedTag} (dist-tag: ${distTag}, tarball: ${tarballName}).`);
