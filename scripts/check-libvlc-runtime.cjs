// Functional check for a built or packaged LibVLC helper and its pruned plugin set.
// It runs the exact pipeline from libvlc-proxy-helper/Program.cs against local
// fixtures and requires an MPEG-TS response whose programme map announces AAC
// audio and the source video. The default fixtures are MPEG-TS with MPEG-2 video
// and AC-3 audio, and MPEG-TS with H.264 video and AAC audio.
// --include-hls adds an HLS fixture with AAC audio. HLS currently never starts
// because the helper passes --http-continuous, which makes the HTTP access
// re-read the playlist forever instead of reaching its end.
//
//   node scripts/check-libvlc-runtime.cjs [--include-hls] [helper directory] [ffmpeg path]
//
// Defaults to native-runtime/<platform>-<arch>/libvlc-proxy and the staged FFmpeg.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const PACKET = 188;
const AAC_STREAM_TYPES = new Set([0x0f, 0x11]);
const VIDEO_STREAM_TYPES = new Set([0x02, 0x1b]);

function helperEnvironment() {
  // Pass only what a process needs to start. Signing secrets and tokens stay out,
  // and a bogus DOTNET_ROOT proves the helper does not use an installed runtime.
  const keep = [
    'PATH', 'Path', 'PATHEXT', 'HOME', 'USER', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SystemRoot', 'SYSTEMROOT', 'windir',
    'ComSpec', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'
  ];
  const env = Object.fromEntries(keep.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const missingDotnet = path.join(os.tmpdir(), 'freaky-no-system-dotnet');
  return { ...env, DOTNET_ROOT: missingDotnet, DOTNET_ROOT_X64: missingDotnet, DOTNET_MULTILEVEL_LOOKUP: '0' };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', env: helperEnvironment(), timeout: 120_000, windowsHide: true, ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${path.basename(command)} failed: ${(result.stderr || result.stdout || '').slice(-2000)}`);
  return result.stdout;
}

function createFixtures(ffmpeg, directory, includeHls) {
  const sources = ['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '30'];
  // AC-3 audio proves avcodec replaces the GPL-only a52 decoder.
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...sources,
    '-c:v', 'mpeg2video', '-q:v', '6', '-c:a', 'ac3', '-b:a', '128k', '-ac', '2', '-f', 'mpegts', path.join(directory, 'fixture.ts')]);
  // H.264 with AAC is the common IPTV case and proves avcodec replaces faad.
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...sources,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
    '-f', 'mpegts', path.join(directory, 'fixture-h264.ts')]);
  if (!includeHls) return;
  // HLS with AAC proves the adaptive demuxer and that avcodec replaces faad.
  const hls = path.join(directory, 'hls');
  fs.mkdirSync(hls);
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...sources,
    '-c:v', 'mpeg2video', '-q:v', '6', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(hls, 'segment%03d.ts'),
    path.join(hls, 'index.m3u8')]);
}

function serveFixtures(directory) {
  const types = { '.ts': 'video/mp2t', '.m3u8': 'application/vnd.apple.mpegurl' };
  const server = http.createServer((req, res) => {
    const relative = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname).replace(/^\/+/, '');
    const file = path.resolve(directory, relative);
    if (!file.startsWith(`${directory}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Incremental MPEG-TS reader: follows the PAT to the PMT and records every
// programme map it sees. VLC first announces video only and adds the
// transcoded audio in a later PMT version.
class ProgramMapReader {
  constructor() {
    this.pending = Buffer.alloc(0);
    this.aligned = false;
    this.pmtPid = -1;
    this.streamTypes = null;
    this.bytes = 0;
  }

  feed(chunk) {
    this.bytes += chunk.length;
    let buffer = Buffer.concat([this.pending, chunk]);
    if (!this.aligned) {
      let offset = buffer.indexOf(0x47);
      while (offset >= 0 && offset + PACKET * 2 < buffer.length && !(buffer[offset + PACKET] === 0x47 && buffer[offset + PACKET * 2] === 0x47)) {
        offset = buffer.indexOf(0x47, offset + 1);
      }
      if (offset < 0 || offset + PACKET * 2 >= buffer.length) {
        this.pending = buffer.subarray(Math.max(0, buffer.length - PACKET * 3));
        return this.streamTypes;
      }
      buffer = buffer.subarray(offset);
      this.aligned = true;
    }
    let offset = 0;
    for (; offset + PACKET <= buffer.length; offset += PACKET) {
      if (buffer[offset] !== 0x47) throw new Error('LibVLC output is not an MPEG-TS stream.');
      this.readPacket(buffer.subarray(offset, offset + PACKET));
    }
    this.pending = Buffer.from(buffer.subarray(offset));
    return this.streamTypes;
  }

  readPacket(packet) {
    const pid = ((packet[1] & 0x1f) << 8) | packet[2];
    const unitStart = (packet[1] & 0x40) !== 0;
    const adaptation = (packet[3] >> 4) & 0x3;
    if (!unitStart || adaptation === 2 || (pid !== 0 && pid !== this.pmtPid)) return;
    let payload = 4;
    if (adaptation === 3) payload += 1 + packet[4];
    payload += 1 + packet[payload];
    if (payload + 3 > PACKET) return;
    const sectionLength = ((packet[payload + 1] & 0x0f) << 8) | packet[payload + 2];
    const end = Math.min(payload + 3 + sectionLength - 4, PACKET);
    if (pid === 0 && packet[payload] === 0x00) {
      for (let entry = payload + 8; entry + 4 <= end; entry += 4) {
        const program = (packet[entry] << 8) | packet[entry + 1];
        if (program !== 0) this.pmtPid = ((packet[entry + 2] & 0x1f) << 8) | packet[entry + 3];
      }
    } else if (pid === this.pmtPid && packet[payload] === 0x02) {
      const programInfoLength = ((packet[payload + 10] & 0x0f) << 8) | packet[payload + 11];
      const streamTypes = [];
      for (let entry = payload + 12 + programInfoLength; entry + 5 <= end;) {
        streamTypes.push(packet[entry]);
        entry += 5 + (((packet[entry + 3] & 0x0f) << 8) | packet[entry + 4]);
      }
      this.streamTypes = streamTypes;
    }
  }
}

const isComplete = streamTypes => Boolean(streamTypes) &&
  streamTypes.some(type => AAC_STREAM_TYPES.has(type)) && streamTypes.some(type => VIDEO_STREAM_TYPES.has(type));

async function waitForPort(port, child, deadline) {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`LibVLC helper exited early with status ${child.exitCode}.`);
    const open = await new Promise(resolve => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (open) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('LibVLC helper did not open its HTTP output.');
}

function readOutput(url, deadline) {
  return new Promise((resolve, reject) => {
    const reader = new ProgramMapReader();
    const request = http.get(url, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`LibVLC output returned HTTP ${response.statusCode}.`));
        return;
      }
      response.on('data', chunk => {
        try {
          if (isComplete(reader.feed(chunk))) {
            request.destroy();
            resolve({ bytes: reader.bytes, streamTypes: reader.streamTypes });
          }
        } catch (error) {
          request.destroy();
          reject(error);
        }
      });
      response.on('end', () => reject(new Error(`LibVLC output ended after ${reader.bytes} bytes; stream types ${reader.streamTypes?.join(', ') || 'none'}.`)));
      response.on('error', reject);
    });
    request.on('error', reject);
    const timer = setTimeout(() => request.destroy(new Error(
      `Timed out reading LibVLC output after ${reader.bytes} bytes; stream types ${reader.streamTypes?.join(', ') || 'none'}.`
    )), Math.max(1000, deadline - Date.now()));
    request.on('close', () => clearTimeout(timer));
  });
}

async function runPipeline(helper, sourceUrl, timeoutMs) {
  const port = await freePort();
  const key = crypto.randomBytes(24).toString('hex');
  const child = spawn(helper, [], {
    env: { ...helperEnvironment(), IPTV_PROXY_SOURCE_URL: sourceUrl, IPTV_PROXY_PORT: String(port), IPTV_PROXY_OUTPUT_KEY: key },
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4000); });
  const deadline = Date.now() + timeoutMs;
  try {
    await waitForPort(port, child, deadline);
    const output = await readOutput(`http://127.0.0.1:${port}/${key}/stream`, deadline);
    return output;
  } catch (error) {
    error.message = `${new URL(sourceUrl).pathname}: ${error.message}${stderr ? `\n${stderr.trim()}` : ''}`;
    throw error;
  } finally {
    child.stdin.end();
    const exited = await Promise.race([
      new Promise(resolve => child.once('exit', () => resolve(true))),
      new Promise(resolve => setTimeout(() => resolve(false), 5000))
    ]);
    if (!exited && child.exitCode === null) child.kill('SIGKILL');
  }
}

async function checkLibVlcRuntime({ helper, ffmpeg, includeHls = false, timeoutMs = process.platform === 'darwin' ? 90_000 : 45_000 }) {
  fs.accessSync(helper, fs.constants.X_OK);
  fs.accessSync(ffmpeg, fs.constants.X_OK);
  const probe = spawnSync(helper, ['--verify-runtime'], { encoding: 'utf8', env: helperEnvironment(), timeout: 180_000, windowsHide: true });
  assert.equal(probe.status, 0, probe.stderr || probe.error?.message || 'LibVLC runtime failed to load.');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-libvlc-check-'));
  let server;
  try {
    createFixtures(ffmpeg, directory, includeHls);
    server = await serveFixtures(directory);
    const base = `http://127.0.0.1:${server.address().port}`;
    const results = {};
    results.mpegts = await runPipeline(helper, `${base}/fixture.ts`, timeoutMs);
    results.h264 = await runPipeline(helper, `${base}/fixture-h264.ts`, timeoutMs);
    if (includeHls) results.hls = await runPipeline(helper, `${base}/hls/index.m3u8`, timeoutMs);
    return { version: probe.stdout.trim(), results };
  } finally {
    server?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { checkLibVlcRuntime, ProgramMapReader };

if (require.main === module) {
  const projectRoot = path.resolve(__dirname, '..');
  const runtime = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
  const args = process.argv.slice(2);
  const includeHls = args.includes('--include-hls');
  const [helperArgument, ffmpegArgument] = args.filter(argument => argument !== '--include-hls');
  const helperDirectory = path.resolve(helperArgument || path.join(projectRoot, 'native-runtime', runtime, 'libvlc-proxy'));
  const helper = path.join(helperDirectory, process.platform === 'win32' ? 'LibVlcProxyHelper.exe' : 'LibVlcProxyHelper');
  const ffmpeg = path.resolve(ffmpegArgument || path.join(projectRoot, 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  checkLibVlcRuntime({ helper, ffmpeg, includeHls }).then(result => {
    console.log(JSON.stringify({ libvlc: 'ok', version: result.version, mpegtsStreamTypes: result.results.mpegts.streamTypes, h264StreamTypes: result.results.h264.streamTypes, hlsStreamTypes: result.results.hls?.streamTypes }));
  }, error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
