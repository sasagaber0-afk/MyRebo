#!/usr/bin/env node
/**
 * Merges two electron-builder macOS update metadata YAML files (arm64 + x64)
 * into a single unified latest-mac.yml / beta-mac.yml / rc-mac.yml containing both arch zip entries.
 */
const fs = require('node:fs');
const path = require('node:path');

function stripQuotes(val) {
  const t = String(val || '').trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1);
  }
  return t;
}

function parseMacUpdateYaml(content) {
  const lines = String(content || '').split(/\r?\n/);
  let version = '';
  let releaseDate = '';
  let topPath = '';
  let topSha512 = '';
  const files = [];
  let inFiles = false;
  let cur = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t') && !trimmed.startsWith('-')) {
      inFiles = false;
      if (cur) {
        files.push(cur);
        cur = null;
      }
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx < 0) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const val = stripQuotes(trimmed.slice(colonIdx + 1));
      if (key === 'version') version = val;
      else if (key === 'releaseDate') releaseDate = val;
      else if (key === 'path') topPath = val;
      else if (key === 'sha512') topSha512 = val;
      else if (key === 'files') inFiles = true;
      continue;
    }

    if (inFiles) {
      if (trimmed.startsWith('- ')) {
        if (cur) files.push(cur);
        cur = {};
        const rest = trimmed.slice(2).trim();
        const colonIdx = rest.indexOf(':');
        if (colonIdx > 0) {
          const k = rest.slice(0, colonIdx).trim();
          const v = stripQuotes(rest.slice(colonIdx + 1));
          cur[k] = k === 'size' ? Number(v) : v;
        }
      } else if (cur) {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx > 0) {
          const k = trimmed.slice(0, colonIdx).trim();
          const v = stripQuotes(trimmed.slice(colonIdx + 1));
          cur[k] = k === 'size' ? Number(v) : v;
        }
      }
    }
  }
  if (cur) files.push(cur);

  if (files.length === 0 && topPath && topSha512) {
    files.push({ url: topPath, sha512: topSha512 });
  }

  return { version, releaseDate, topPath, topSha512, files };
}

function mergeMacUpdateYamlContents(arm64Content, x64Content) {
  const a = parseMacUpdateYaml(arm64Content);
  const b = parseMacUpdateYaml(x64Content);

  if (!a.version || !b.version) {
    throw new Error('Both macOS update YAML inputs must declare a version');
  }
  if (a.version !== b.version) {
    throw new Error(`macOS update YAML version mismatch: ${a.version} !== ${b.version}`);
  }

  const seen = new Set();
  const mergedFiles = [];
  for (const entry of [...a.files, ...b.files]) {
    if (!entry || !entry.url || !entry.sha512) continue;
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    mergedFiles.push(entry);
  }
  if (mergedFiles.length === 0) {
    throw new Error('No valid zip entries found across macOS update YAML files');
  }

  const primary = mergedFiles[0];
  const releaseDate = a.releaseDate || b.releaseDate || new Date().toISOString();
  const outLines = [
    `version: ${a.version}`,
    'files:',
  ];
  for (const f of mergedFiles) {
    outLines.push(`  - url: ${f.url}`);
    outLines.push(`    sha512: ${f.sha512}`);
    if (typeof f.size === 'number' && Number.isFinite(f.size) && f.size > 0) {
      outLines.push(`    size: ${f.size}`);
    }
  }
  outLines.push(`path: ${primary.url}`);
  outLines.push(`sha512: ${primary.sha512}`);
  outLines.push(`releaseDate: '${releaseDate}'`);
  outLines.push('');

  return {
    version: a.version,
    files: mergedFiles,
    yaml: outLines.join('\n'),
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--arm64') opts.arm64 = argv[++i];
    else if (argv[i] === '--x64') opts.x64 = argv[++i];
    else if (argv[i] === '--out') opts.out = argv[++i];
  }
  return opts;
}

if (require.main === module) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (!opts.arm64 || !opts.x64 || !opts.out) {
      throw new Error('Usage: node scripts/mergeMacUpdateYml.cjs --arm64 <path> --x64 <path> --out <path>');
    }
    const arm64Content = fs.readFileSync(path.resolve(opts.arm64), 'utf8');
    const x64Content = fs.readFileSync(path.resolve(opts.x64), 'utf8');
    const merged = mergeMacUpdateYamlContents(arm64Content, x64Content);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.out), merged.yaml, 'utf8');
    console.log(
      `[mergeMacUpdateYml] PASS -> version=${merged.version}, entries=${merged.files.map((f) => f.url).join(', ')}`
    );
  } catch (err) {
    console.error(`[mergeMacUpdateYml] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  parseMacUpdateYaml,
  mergeMacUpdateYamlContents,
};
