const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const pkgPath = path.resolve(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const version = pkg.version;
const releaseDir = path.resolve(__dirname, '..', 'release');

const argPlatform = process.argv.find((a) => a.startsWith('--platform='))?.split('=')[1] ?? 'all';
const allowMissingYml = process.argv.includes('--allow-missing-yml');

function fail(msg) {
  console.error(`[verifyReleaseArtifacts] ERROR: ${msg}`);
  process.exit(1);
}

function assertExistsMinBytes(fileName, minBytes) {
  const fullPath = path.join(releaseDir, fileName);
  if (!fs.existsSync(fullPath)) {
    fail(`Missing required release artifact: ${fileName} (expected in ${releaseDir})`);
  }
  const size = fs.statSync(fullPath).size;
  if (size < minBytes) {
    fail(`Artifact ${fileName} is too small (${size} bytes, minimum ${minBytes})`);
  }
  return { fullPath, size };
}

function assertValidBlockmap(fileName) {
  const fullPath = path.join(releaseDir, fileName);
  if (!fs.existsSync(fullPath)) {
    fail(`Missing required blockmap file: ${fileName}`);
  }
  const raw = fs.readFileSync(fullPath);
  let json;
  try {
    json = JSON.parse(zlib.gunzipSync(raw).toString('utf8'));
  } catch (err) {
    fail(`Blockmap ${fileName} is not valid gzipped JSON: ${err.message}`);
  }
  if (String(json.version ?? '') !== '2' || !Array.isArray(json.files) || json.files.length === 0) {
    fail(`Blockmap ${fileName} does not have valid v2 files array`);
  }
  const entry = json.files[0];
  if (!Array.isArray(entry.sizes) || !Array.isArray(entry.checksums) || entry.sizes.length === 0 || entry.sizes.length !== entry.checksums.length) {
    fail(`Blockmap ${fileName} has invalid chunk sizes/checksums`);
  }
  return entry.sizes.length;
}

function assertUpdateYaml(fileName, expectedPrimaryArtifact) {
  const fullPath = path.join(releaseDir, fileName);
  if (!fs.existsSync(fullPath)) {
    if (allowMissingYml) {
      console.warn(`[verifyReleaseArtifacts] WARNING: ${fileName} absent (--allow-missing-yml passed)`);
      return;
    }
    fail(`Missing required update metadata: ${fileName}`);
  }
  const text = fs.readFileSync(fullPath, 'utf8');
  if (!text.includes(`version: ${version}`) && !text.includes(`version: '${version}'`) && !text.includes(`version: "${version}"`)) {
    fail(`${fileName} does not declare expected version ${version}`);
  }
  if (!text.includes('sha512:')) {
    fail(`${fileName} is missing mandatory sha512 integrity hash`);
  }
  if (expectedPrimaryArtifact && !text.includes(expectedPrimaryArtifact)) {
    fail(`${fileName} does not reference expected artifact "${expectedPrimaryArtifact}"`);
  }
}

if (!fs.existsSync(releaseDir)) {
  fail(`Release output directory does not exist: ${releaseDir}`);
}

const summary = [];

if (argPlatform === 'win' || argPlatform === 'all') {
  const exeName = `SlideFlow-Studio-Setup-${version}-x64.exe`;
  const blockmapName = `${exeName}.blockmap`;
  const exe = assertExistsMinBytes(exeName, 20 * 1024 * 1024);
  const chunks = assertValidBlockmap(blockmapName);
  assertUpdateYaml('latest.yml', exeName);
  summary.push(`win: ${exeName} (${(exe.size / (1024 * 1024)).toFixed(1)} MB), ${blockmapName} (${chunks} chunks), latest.yml`);
}

if (argPlatform === 'mac' || argPlatform === 'all') {
  const dmgName = `SlideFlow-Studio-${version}-x64.dmg`;
  const zipName = `SlideFlow-Studio-${version}-x64.zip`;
  const blockmapName = `${zipName}.blockmap`;
  const dmg = assertExistsMinBytes(dmgName, 20 * 1024 * 1024);
  const zip = assertExistsMinBytes(zipName, 20 * 1024 * 1024);
  const chunks = assertValidBlockmap(blockmapName);
  assertUpdateYaml('latest-mac.yml', zipName);
  summary.push(`mac: ${dmgName} (${(dmg.size / (1024 * 1024)).toFixed(1)} MB), ${zipName} (${(zip.size / (1024 * 1024)).toFixed(1)} MB), ${blockmapName} (${chunks} chunks), latest-mac.yml`);
}

console.log('[verifyReleaseArtifacts] PASS ->', summary.join(' | '));
