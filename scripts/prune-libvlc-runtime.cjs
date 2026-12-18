const fs = require('node:fs');
const path = require('node:path');
const { pruneLibVlcPlugins } = require('./libvlc-plugins.cjs');

const projectRoot = path.resolve(__dirname, '..');
const libvlcRoot = path.resolve(projectRoot, 'native-runtime', 'win-x64', 'libvlc-proxy', 'libvlc');
const x86Runtime = path.join(libvlcRoot, 'win-x86');
const x64Runtime = path.join(libvlcRoot, 'win-x64');

function removeInside(parent, name) {
  const target = path.resolve(parent, name);
  if (path.dirname(target) !== parent) throw new Error(`Refusing to remove unexpected path: ${target}`);
  fs.rmSync(target, { recursive: true, force: true });
}

if (!fs.existsSync(path.join(x64Runtime, 'libvlc.dll'))) throw new Error(`LibVLC x64 runtime not found: ${x64Runtime}`);

// The x64 release never loads the 32-bit runtime.
removeInside(libvlcRoot, 'win-x86');
// The helper starts LibVLC with Lua disabled for probing and never uses Lua
// scripts, HRTF spatial audio or import libraries.
for (const name of ['lua', 'hrtfs']) removeInside(x64Runtime, name);
for (const name of fs.readdirSync(x64Runtime)) {
  if (name.toLowerCase().endsWith('.lib')) removeInside(x64Runtime, name);
}

const { kept, removed } = pruneLibVlcPlugins(path.join(x64Runtime, 'plugins'));
fs.writeFileSync(path.join(x64Runtime, 'plugins.json'), `${JSON.stringify({ plugins: kept }, null, 2)}\n`, 'utf8');
console.log(`Pruned the x64 LibVLC runtime: ${kept.length} plugins kept, ${removed.length} files removed; 32-bit runtime removed (${path.basename(x86Runtime)}).`);
