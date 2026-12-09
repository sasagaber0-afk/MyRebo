#!/usr/bin/env node
/**
 * Generate deterministic intra-only Constant Frame Rate (CFR) VP8 WebM test fixtures
 * for SlideFlow Studio medical video cine frame-stepping verification.
 *
 * Every frame encodes distinct RGB values + a moving bar so Chromium <video> pixel
 * sampling can deterministically verify exact +1f / -1f / +5f frame transitions.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function resolveBinary(name) {
  const envKey = name.toUpperCase() + '_BIN';
  if (process.env[envKey] && fs.existsSync(process.env[envKey])) {
    return process.env[envKey];
  }
  const which = spawnSync('which', [name], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }
  const localBin = path.join(os.homedir(), '.local', 'bin', name);
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  throw new Error(`Required media tool "${name}" was not found on PATH or in ~/.local/bin`);
}

function buildClipsSpec() {
  return [
    { name: 'cine_cfr_24fps.webm', fps: 24, durationSec: 2.0 },
    { name: 'cine_cfr_30fps.webm', fps: 30, durationSec: 2.0 },
    { name: 'cine_cfr_60fps.webm', fps: 60, durationSec: 1.0 },
  ];
}

function generateFixtures(outDir = path.join(os.tmpdir(), 'slideflow_qa_video_fixtures')) {
  const ffmpeg = resolveBinary('ffmpeg');
  const ffprobe = resolveBinary('ffprobe');
  fs.mkdirSync(outDir, { recursive: true });

  const manifest = [];
  for (const spec of buildClipsSpec()) {
    const outPath = path.join(outDir, spec.name);
    const vf = [
      'format=rgb24',
      "geq=r='if(between(X\\,mod(N*16\\,W-24)\\,mod(N*16\\,W-24)+24)\\,255\\,clip(32+mod(N*47\\,192)\\,0\\,255))':g='if(between(X\\,mod(N*16\\,W-24)\\,mod(N*16\\,W-24)+24)\\,255\\,clip(24+mod(N*97\\,192)\\,0\\,255))':b='if(between(X\\,mod(N*16\\,W-24)\\,mod(N*16\\,W-24)+24)\\,255\\,clip(40+mod(N*151\\,192)\\,0\\,255))'",
      'format=yuv420p',
    ].join(',');

    const gen = spawnSync(
      ffmpeg,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=black:s=320x240:r=${spec.fps}:d=${spec.durationSec}`,
        '-vf',
        vf,
        '-c:v',
        'libvpx',
        '-g',
        '1',
        '-keyint_min',
        '1',
        '-b:v',
        '1500k',
        '-r',
        String(spec.fps),
        '-an',
        outPath,
      ],
      { encoding: 'utf8', timeout: 60000 }
    );
    if (gen.status !== 0) {
      throw new Error(`ffmpeg failed for ${spec.name}: ${gen.stderr}`);
    }

    const probe = spawnSync(
      ffprobe,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-count_packets',
        '-show_entries',
        'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,nb_read_packets',
        '-of',
        'json',
        outPath,
      ],
      { encoding: 'utf8', timeout: 15000 }
    );
    if (probe.status !== 0) {
      throw new Error(`ffprobe failed for ${spec.name}: ${probe.stderr}`);
    }
    const parsed = JSON.parse(probe.stdout);
    const stream = parsed.streams?.[0] ?? {};
    const sizeBytes = fs.statSync(outPath).size;
    manifest.push({
      fileName: spec.name,
      filePath: outPath,
      fps: spec.fps,
      durationSec: spec.durationSec,
      sizeBytes,
      codec: stream.codec_name,
      width: stream.width,
      height: stream.height,
      rFrameRate: stream.r_frame_rate,
      avgFrameRate: stream.avg_frame_rate,
      packetCount: Number(stream.nb_read_packets || 0),
    });
  }
  return { outDir, manifest };
}

if (require.main === module) {
  const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const result = generateFixtures(targetDir);
  console.log(JSON.stringify(result, null, 2));
}

module.exports = { generateFixtures };
