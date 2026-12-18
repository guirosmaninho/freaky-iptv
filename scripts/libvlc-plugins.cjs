const fs = require('node:fs');
const path = require('node:path');

// The LibVLC helper (libvlc-proxy-helper/Program.cs) is headless. It reads one
// loopback HTTP URL served by electron/nativeProxyInput.cjs (HLS playlists are
// rewritten to loopback URLs as well), passes video through untouched, transcodes
// audio to AAC and serves MPEG-TS over loopback HTTP:
//   #transcode{acodec=mp4a,...}:std{access=http,mux=ts,dst=127.0.0.1:<port>/<key>/stream}
// With --stdout the same stream goes to standard output (access=file, dst=-).
// Only the modules on that path ship. Everything else in the upstream VLC
// distribution (GUI, video/audio output, video filters, disc access, encoders
// such as x264/x265, GPL-only decoders such as faad/mad/a52/dca, teletext,
// Lua, TLS, service discovery) is removed.
//
// Keys are the Windows NuGet plugin categories. macOS VLC.app uses a flat folder.
const LIBVLC_PLUGIN_ALLOW_LIST = Object.freeze({
  // http-reconnect is declared by http; http-continuous by https. LibVLC rejects
  // unknown command-line options, so both modules must stay.
  access: ['http', 'https'],
  // http serves the loopback stream; file writes it to standard output in --stdout mode.
  access_output: ['access_output_http', 'access_output_file'],
  // Format, rate and channel conversion inside the audio transcode chain.
  audio_filter: [
    'audio_format', 'remap', 'simple_channel_mixer', 'trivial_channel_mixer',
    'speex_resampler', 'ugly_resampler', 'samplerate'
  ],
  audio_mixer: ['float_mixer', 'integer_mixer'],
  // avcodec decodes AAC, MP3, AC-3, E-AC-3, DTS and others, encodes mp4a and
  // declares avcodec-hw. The rest cover broadcast audio without GPL-only libraries.
  codec: ['avcodec', 'mpg123', 'lpcm', 'araw', 'adpcm', 'aes3', 'g711', 'flac', 'opus', 'vorbis', 'speex'],
  demux: ['adaptive', 'ts', 'es', 'ps', 'mp4', 'mkv', 'avi', 'asf', 'ogg', 'h26x', 'mpgv', 'vc1', 'flacsys', 'wav', 'playlist'],
  misc: ['xml'],
  mux: ['mux_ts'],
  // Stream output packetizes every elementary stream it passes through.
  packetizer: [
    'packetizer_copy', 'packetizer_h264', 'packetizer_hevc', 'packetizer_av1', 'packetizer_mpegvideo',
    'packetizer_mpeg4video', 'packetizer_vc1', 'packetizer_dirac', 'packetizer_mpeg4audio',
    'packetizer_mpegaudio', 'packetizer_a52', 'packetizer_dts', 'packetizer_mlp', 'packetizer_flac'
  ],
  stream_filter: ['cache_block', 'cache_read', 'prefetch', 'inflate', 'skiptags'],
  stream_out: ['stream_out_transcode', 'stream_out_standard']
});

// Present in only one upstream distribution. Everything else is required.
// The Windows NuGet runtime has neither libsamplerate nor the A/52 packetizer;
// packetizer_copy and avcodec cover A/52 there.
const OPTIONAL_PLUGINS = new Set(['samplerate', 'packetizer_a52']);

// Never ship these, even if a future allow-list edit adds them by mistake.
const DENIED_PLUGINS = Object.freeze([
  'x264', 'x26410b', 'x265', 'faad', 'mad', 'a52', 'dca', 'mpeg2', 'postproc', 'dvdnav', 'dvdread',
  'zvbi', 'sid', 'cdda', 'vcd', 'lua', 'gnutls', 'securetransport', 'goom', 'projectm', 'live555',
  'macosx', 'qt', 'skins2', 'upnp', 'microdns', 'bonjour', 'decomp'
]);

const allowedPluginNames = () => new Set(Object.values(LIBVLC_PLUGIN_ALLOW_LIST).flat());

function pluginNameFromFile(fileName) {
  const match = /^lib(.+)_plugin\.(?:dll|dylib)$/.exec(fileName);
  return match ? match[1] : null;
}

function assertAllowListIsSafe() {
  const allowed = allowedPluginNames();
  for (const denied of DENIED_PLUGINS) {
    if (allowed.has(denied)) throw new Error(`LibVLC plugin ${denied} must not be allow-listed.`);
  }
}

function collectFiles(root) {
  const files = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      else files.push(fullPath);
    }
  }
  return files;
}

function removeEmptyDirectories(root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(root, entry.name);
    removeEmptyDirectories(directory);
    if (fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  }
}

/**
 * Keeps only allow-listed plugins below pluginsRoot and removes every other
 * file (plugin caches, Java archives, unknown files). Throws when a required
 * plugin is missing so a pruned runtime can never silently lose a stage.
 */
function pruneLibVlcPlugins(pluginsRoot, { dryRun = false } = {}) {
  assertAllowListIsSafe();
  if (!fs.statSync(pluginsRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`LibVLC plugin directory not found: ${pluginsRoot}`);
  }
  const allowed = allowedPluginNames();
  const kept = [];
  const removed = [];
  for (const file of collectFiles(pluginsRoot)) {
    const name = pluginNameFromFile(path.basename(file));
    if (name && allowed.has(name)) {
      kept.push(name);
      continue;
    }
    removed.push(path.relative(pluginsRoot, file));
    if (!dryRun) fs.rmSync(file, { force: true });
  }
  if (!dryRun) removeEmptyDirectories(pluginsRoot);
  const keptSet = new Set(kept);
  const missing = [...allowed].filter(name => !keptSet.has(name) && !OPTIONAL_PLUGINS.has(name));
  if (missing.length > 0) throw new Error(`LibVLC runtime is missing required plugins: ${missing.sort().join(', ')}`);
  return { kept: [...keptSet].sort(), removed: removed.sort() };
}

module.exports = {
  LIBVLC_PLUGIN_ALLOW_LIST,
  OPTIONAL_PLUGINS,
  DENIED_PLUGINS,
  allowedPluginNames,
  pluginNameFromFile,
  pruneLibVlcPlugins
};

if (require.main === module) {
  // Usage: node scripts/libvlc-plugins.cjs --check <plugins directory>
  const [flag, directory] = process.argv.slice(2);
  if (flag !== '--check' || !directory) {
    console.error('Usage: node scripts/libvlc-plugins.cjs --check <plugins directory>');
    process.exit(2);
  }
  try {
    const { kept, removed } = pruneLibVlcPlugins(path.resolve(directory), { dryRun: true });
    console.log(JSON.stringify({ kept: kept.length, wouldRemove: removed.length, removed }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
