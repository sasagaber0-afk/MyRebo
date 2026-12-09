#!/usr/bin/env node
/**
 * Ensures electron-builder update metadata YAML matches the version's channel filename
 * (e.g. latest-mac.yml -> beta-mac.yml and latest.yml -> beta.yml for prerelease versions).
 */
const fs = require('node:fs');
const path = require('node:path');
const { resolveUpdateMetadataFilenames } = require('./verifyReleaseArtifacts.cjs');

function ensureChannelUpdateYml(options = {}) {
  const pkgPath = path.resolve(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = options.version || pkg.version;
  const releaseDir = path.resolve(options.releaseDir || path.resolve(__dirname, '..', 'release'));
  const meta = resolveUpdateMetadataFilenames(version);

  const pairs = [
    ['latest-mac.yml', meta.macYml],
    ['latest.yml', meta.winYml],
  ];
  const copied = [];
  for (const [srcName, dstName] of pairs) {
    if (srcName === dstName) continue;
    const src = path.join(releaseDir, srcName);
    const dst = path.join(releaseDir, dstName);
    if (fs.existsSync(src)) {
      const content = fs.readFileSync(src, 'utf8');
      if (content.includes(`version: ${version}`) || content.includes(`version: '${version}'`) || content.includes(`version: "${version}"`)) {
        fs.writeFileSync(dst, content, 'utf8');
        copied.push(`${srcName} -> ${dstName}`);
      }
    }
  }
  return { version, channel: meta.channel, copied };
}

if (require.main === module) {
  const releaseDirArg = process.argv.find((a) => a.startsWith('--release-dir='))?.split('=')[1];
  const res = ensureChannelUpdateYml({ releaseDir: releaseDirArg });
  console.log(`[ensureChannelUpdateYml] version=${res.version} channel=${res.channel} updated=${res.copied.join(', ') || 'none'}`);
}

module.exports = { ensureChannelUpdateYml };
