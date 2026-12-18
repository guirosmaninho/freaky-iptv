// Places the pinned ffmpeg-static executable for one target in node_modules/ffmpeg-static.
// Every download is verified against scripts/ffmpeg-runtime.cjs before it is used;
// any mismatch or network failure stops the build (fail closed).
//
//   node scripts/prepare-ffmpeg.cjs <win-x64|darwin-x64|darwin-arm64>
//   node scripts/prepare-ffmpeg.cjs --verify <runtime> [ffmpeg path]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { FFMPEG_RELEASE, FFMPEG_TARGETS, assetUrls, assertPinnedFfmpeg, sha256Buffer, sha256File } = require('./ffmpeg-runtime.cjs');

const projectRoot = path.resolve(__dirname, '..');
const packageRoot = path.join(projectRoot, 'node_modules', 'ffmpeg-static');
const markerPath = path.join(projectRoot, '.ffmpeg-target');
const binaryNames = ['ffmpeg', 'ffmpeg.exe'];
const metadataSuffixes = ['', '.README', '.LICENSE'];
const cacheDirectory = path.join(os.tmpdir(), `freaky-ffmpeg-${FFMPEG_RELEASE}`);

function usage() {
  return `Usage: node scripts/prepare-ffmpeg.cjs <${Object.keys(FFMPEG_TARGETS).join('|')}> | --verify <runtime> [ffmpeg path]`;
}

async function download(url, expectedSha256, label) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const actual = sha256Buffer(buffer);
      if (actual !== expectedSha256) {
        // A checksum mismatch is not retried: the published asset differs from the pin.
        const error = new Error(`${label} checksum mismatch: expected ${expectedSha256}, received ${actual}.`);
        error.fatal = true;
        throw error;
      }
      return buffer;
    } catch (error) {
      if (error.fatal) throw error;
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, attempt * 2000));
    }
  }
  throw new Error(`Could not download ${label}: ${lastError?.message || 'unknown error'}`);
}

async function cachedAsset(url, expectedSha256, label) {
  const cached = path.join(cacheDirectory, `${expectedSha256}-${path.basename(new URL(url).pathname)}`);
  if (fs.existsSync(cached) && sha256File(cached) === expectedSha256) return fs.readFileSync(cached);
  const buffer = await download(url, expectedSha256, label);
  fs.mkdirSync(cacheDirectory, { recursive: true });
  fs.writeFileSync(`${cached}.partial`, buffer);
  fs.renameSync(`${cached}.partial`, cached);
  return buffer;
}

function writeAtomically(filePath, buffer, mode) {
  const temporary = `${filePath}.partial`;
  fs.writeFileSync(temporary, buffer, { mode });
  fs.renameSync(temporary, filePath);
}

function isPrepared(runtime, target) {
  const marker = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, 'utf8').trim() : '';
  const binary = path.join(packageRoot, target.binary);
  if (marker !== runtime || !fs.existsSync(binary)) return false;
  return sha256File(binary) === target.sha256 &&
    sha256File(`${binary}.README`) === target.readme &&
    sha256File(`${binary}.LICENSE`) === target.license;
}

async function prepare(runtime) {
  const target = FFMPEG_TARGETS[runtime];
  if (!target) throw new Error(usage());
  if (!fs.existsSync(packageRoot)) throw new Error(`ffmpeg-static is not installed: ${packageRoot}`);
  try {
    if (isPrepared(runtime, target)) {
      console.log(`FFmpeg ${FFMPEG_RELEASE} already prepared and verified for ${runtime}.`);
      return;
    }
  } catch {
    // Missing metadata files: prepare again.
  }

  // Remove every platform's binary first so a failed run never leaves a stale
  // executable from another target in the package.
  fs.rmSync(markerPath, { force: true });
  for (const binaryName of binaryNames) {
    for (const suffix of metadataSuffixes) fs.rmSync(path.join(packageRoot, `${binaryName}${suffix}`), { force: true });
  }

  const urls = assetUrls(runtime);
  const compressed = await cachedAsset(urls.gzip, target.gzip, `FFmpeg ${runtime} archive`);
  const executable = zlib.gunzipSync(compressed);
  const actual = sha256Buffer(executable);
  if (actual !== target.sha256) throw new Error(`FFmpeg ${runtime} executable checksum mismatch: expected ${target.sha256}, received ${actual}.`);
  const readme = await cachedAsset(urls.readme, target.readme, `FFmpeg ${runtime} README`);
  const license = await cachedAsset(urls.license, target.license, `FFmpeg ${runtime} LICENSE`);

  const binary = path.join(packageRoot, target.binary);
  writeAtomically(binary, executable, 0o755);
  writeAtomically(`${binary}.README`, readme, 0o644);
  writeAtomically(`${binary}.LICENSE`, license, 0o644);
  assertPinnedFfmpeg(runtime, binary);
  fs.writeFileSync(markerPath, `${runtime}\n`, 'utf8');
  console.log(`Prepared FFmpeg ${FFMPEG_RELEASE} for ${runtime} (sha256 ${target.sha256}).`);
}

async function main(args) {
  if (args[0] === '--verify') {
    const runtime = args[1];
    const target = FFMPEG_TARGETS[runtime];
    if (!target) throw new Error(usage());
    const binary = path.resolve(args[2] || path.join(packageRoot, target.binary));
    assertPinnedFfmpeg(runtime, binary);
    console.log(`FFmpeg for ${runtime} matches the pinned checksum.`);
    return;
  }
  await prepare(args[0]);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
