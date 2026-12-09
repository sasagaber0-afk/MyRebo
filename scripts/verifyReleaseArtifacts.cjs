const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

/**
 * Resolves electron-builder's channel metadata filenames from a SemVer string.
 * Stable versions (e.g. 2.0.0) -> latest.yml / latest-mac.yml
 * Prereleases with channel tag (e.g. 2.1.0-beta.1, 2.1.0-rc.2, 2.1.0-alpha.1) -> beta.yml / beta-mac.yml, etc.
 */
function resolveUpdateMetadataFilenames(version) {
  const clean = String(version ?? '').trim().replace(/^v/, '');
  const withoutBuild = clean.split('+')[0];
  const dashIdx = withoutBuild.indexOf('-');
  if (dashIdx === -1) {
    return {
      channel: 'latest',
      winYml: 'latest.yml',
      macYml: 'latest-mac.yml',
      isPrerelease: false,
    };
  }
  const prereleasePart = withoutBuild.slice(dashIdx + 1);
  const firstIdent = prereleasePart.split('.')[0]?.toLowerCase() ?? '';
  const channel = /^[a-z][a-z0-9-]*$/.test(firstIdent) ? firstIdent : 'latest';
  return {
    channel,
    winYml: `${channel}.yml`,
    macYml: `${channel}-mac.yml`,
    isPrerelease: true,
  };
}

function assertExistsMinBytes(releaseDir, fileName, minBytes) {
  const fullPath = path.join(releaseDir, fileName);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing required release artifact: ${fileName} (expected in ${releaseDir})`);
  }
  const size = fs.statSync(fullPath).size;
  if (size < minBytes) {
    throw new Error(`Artifact ${fileName} is too small (${size} bytes, minimum ${minBytes})`);
  }
  return { fullPath, size };
}

function assertValidBlockmap(releaseDir, fileName) {
  const fullPath = path.join(releaseDir, fileName);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing required blockmap file: ${fileName}`);
  }
  const raw = fs.readFileSync(fullPath);
  let json;
  try {
    json = JSON.parse(zlib.gunzipSync(raw).toString('utf8'));
  } catch (err) {
    throw new Error(`Blockmap ${fileName} is not valid gzipped JSON: ${err.message}`);
  }
  if (String(json.version ?? '') !== '2' || !Array.isArray(json.files) || json.files.length === 0) {
    throw new Error(`Blockmap ${fileName} does not have valid v2 files array`);
  }
  const entry = json.files[0];
  if (
    !Array.isArray(entry.sizes) ||
    !Array.isArray(entry.checksums) ||
    entry.sizes.length === 0 ||
    entry.sizes.length !== entry.checksums.length
  ) {
    throw new Error(`Blockmap ${fileName} has invalid chunk sizes/checksums`);
  }
  return entry.sizes.length;
}

function assertUpdateYaml(releaseDir, fileName, version, expectedPrimaryArtifact, allowMissingYml) {
  const fullPath = path.join(releaseDir, fileName);
  if (!fs.existsSync(fullPath)) {
    if (allowMissingYml) {
      return { present: false, fileName };
    }
    throw new Error(`Missing required update metadata: ${fileName}`);
  }
  const text = fs.readFileSync(fullPath, 'utf8');
  if (
    !text.includes(`version: ${version}`) &&
    !text.includes(`version: '${version}'`) &&
    !text.includes(`version: "${version}"`)
  ) {
    throw new Error(`${fileName} does not declare expected version ${version}`);
  }
  if (!text.includes('sha512:')) {
    throw new Error(`${fileName} is missing mandatory sha512 integrity hash`);
  }
  if (expectedPrimaryArtifact) {
    const required = Array.isArray(expectedPrimaryArtifact)
      ? expectedPrimaryArtifact
      : [expectedPrimaryArtifact];
    for (const item of required) {
      if (item && !text.includes(item)) {
        throw new Error(`${fileName} does not reference expected artifact "${item}"`);
      }
    }
  }
  return { present: true, fileName };
}

function verifyMacArch(releaseDir, version, arch, minArtifactBytes) {
  const dmgName = `SlideFlow-Studio-${version}-${arch}.dmg`;
  const zipName = `SlideFlow-Studio-${version}-${arch}.zip`;
  const blockmapName = `${zipName}.blockmap`;
  const dmg = assertExistsMinBytes(releaseDir, dmgName, minArtifactBytes);
  const zip = assertExistsMinBytes(releaseDir, zipName, minArtifactBytes);
  const chunks = assertValidBlockmap(releaseDir, blockmapName);
  return {
    dmgName,
    zipName,
    blockmapName,
    text: `${dmgName} (${(dmg.size / (1024 * 1024)).toFixed(1)} MB), ${zipName} (${(zip.size / (1024 * 1024)).toFixed(1)} MB), ${blockmapName} (${chunks} chunks)`,
  };
}

function verifyReleaseArtifacts(options = {}) {
  const pkgPath = path.resolve(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = options.version || pkg.version;
  const releaseDir = path.resolve(options.releaseDir || path.resolve(__dirname, '..', 'release'));
  const platform = options.platform || 'all';
  const allowMissingYml = Boolean(options.allowMissingYml);
  const minArtifactBytes = options.minArtifactBytes ?? 20 * 1024 * 1024;

  if (!fs.existsSync(releaseDir)) {
    throw new Error(`Release output directory does not exist: ${releaseDir}`);
  }

  const meta = resolveUpdateMetadataFilenames(version);
  const summary = [];

  if (platform === 'win' || platform === 'all') {
    const exeName = `SlideFlow-Studio-Setup-${version}-x64.exe`;
    const blockmapName = `${exeName}.blockmap`;
    const exe = assertExistsMinBytes(releaseDir, exeName, minArtifactBytes);
    const chunks = assertValidBlockmap(releaseDir, blockmapName);
    assertUpdateYaml(releaseDir, meta.winYml, version, exeName, allowMissingYml);
    summary.push(
      `win: ${exeName} (${(exe.size / (1024 * 1024)).toFixed(1)} MB), ${blockmapName} (${chunks} chunks), ${meta.winYml}`
    );
  }

  if (platform === 'mac-arm64' || platform === 'mac-x64') {
    const arch = platform === 'mac-arm64' ? 'arm64' : 'x64';
    const mac = verifyMacArch(releaseDir, version, arch, minArtifactBytes);
    assertUpdateYaml(releaseDir, meta.macYml, version, mac.zipName, allowMissingYml);
    summary.push(`${platform}: ${mac.text}, ${meta.macYml}`);
  }

  if (platform === 'mac' || platform === 'all') {
    const arm = verifyMacArch(releaseDir, version, 'arm64', minArtifactBytes);
    const x64 = verifyMacArch(releaseDir, version, 'x64', minArtifactBytes);
    assertUpdateYaml(releaseDir, meta.macYml, version, [arm.zipName, x64.zipName], allowMissingYml);
    summary.push(`mac-arm64: ${arm.text}`, `mac-x64: ${x64.text}`, `mac-yml: ${meta.macYml}`);
  }

  return {
    version,
    meta,
    summary,
  };
}

if (require.main === module) {
  const argPlatform = process.argv.find((a) => a.startsWith('--platform='))?.split('=')[1] ?? 'all';
  const argVersion = process.argv.find((a) => a.startsWith('--version='))?.split('=')[1];
  const argReleaseDir = process.argv.find((a) => a.startsWith('--release-dir='))?.split('=')[1];
  const allowMissingYml = process.argv.includes('--allow-missing-yml');

  try {
    const result = verifyReleaseArtifacts({
      platform: argPlatform,
      version: argVersion,
      releaseDir: argReleaseDir,
      allowMissingYml,
    });
    console.log('[verifyReleaseArtifacts] PASS ->', result.summary.join(' | '));
  } catch (err) {
    console.error(`[verifyReleaseArtifacts] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  resolveUpdateMetadataFilenames,
  verifyReleaseArtifacts,
};
