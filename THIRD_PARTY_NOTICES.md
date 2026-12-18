# Third-party notices

Freaky IPTV is distributed under the [MIT licence](LICENSE). The Windows and
macOS packages also contain the third-party software listed below, each under
its own licence.

Every package ships the full licence texts in a `licenses` folder:

- macOS: `Freaky IPTV.app/Contents/Resources/licenses`
- Windows: `resources\licenses` in the installation or portable folder

`licenses/manifest.json` maps each component to its texts. `scripts/collect-licenses.cjs`
creates the folder at build time from the exact files that are packaged.

## GPL components

The packages include software licensed under the GNU General Public License:

- **FFmpeg**: every bundled `ffmpeg` executable is a GPL build (GPL-3.0-or-later).
- **VLC plugins**: the LibVLC plugin set is built by VideoLAN with GPL-licensed
  libraries. In particular, its `avcodec` plugin statically links an FFmpeg
  build configured with GPL options, so the plugin set is distributed under
  GPL-2.0-or-later. `libvlc` and `libvlccore` are LGPL-2.1-or-later.

These programs run as separate executables and libraries that Freaky IPTV starts
or loads. They are distributed unmodified, exactly as published by the projects
and builders named below. You may redistribute them under the terms of their
licences. The GPL and LGPL texts are in `licenses/ffmpeg/GPL-3.0.txt`,
`licenses/vlc/GPL-2.0.txt` and `licenses/vlc/LGPL-2.1.txt`.

The corresponding source code is available from the locations listed in each
section. If you cannot obtain the complete corresponding source code of a GPL
component for a Freaky IPTV release from those locations, open an issue at
https://github.com/guirosmaninho/freaky-iptv/issues and the source will be
provided. This offer is valid for at least three years after the last
distribution of that release.

## Native components

### Electron 45.8.0 and Chromium

- Licence: MIT (Electron); Chromium and its dependencies under BSD-3-Clause and
  other licences listed in `licenses/electron/LICENSES.chromium.html`.
- Source: https://github.com/electron/electron/tree/v45.8.0 and
  https://source.chromium.org/chromium. Electron also contains Node.js (MIT),
  https://github.com/nodejs/node.

### FFmpeg (ffmpeg-static b6.1.1)

The `ffmpeg-static` npm package supplies one FFmpeg executable per platform.
The build scripts download release `b6.1.1` from
https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1 and verify
each file against the SHA-256 values in `scripts/ffmpeg-runtime.cjs`. The
builder's configuration and the libraries linked into each executable are in
`licenses/ffmpeg/BUILD-INFORMATION.txt` (macOS: also run `ffmpeg -buildconf`).

| Platform | FFmpeg build | Licence | Corresponding source |
| --- | --- | --- | --- |
| Windows x64 | FFmpeg 6.1.1 "essentials" build by gyan.dev (https://www.gyan.dev/ffmpeg/builds/) | GPL-3.0-or-later | https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz (FFmpeg commit https://github.com/FFmpeg/FFmpeg/commit/e38092ef93) |
| macOS Intel | FFmpeg 6.1.1-tessus by evermeet.cx (https://evermeet.cx/ffmpeg/) | GPL-3.0-or-later | https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz |
| macOS Apple Silicon | FFmpeg 6.0 by osxexperts.net (https://www.osxexperts.net/) | GPL-3.0-or-later; the build is configured with `--enable-nonfree` | https://ffmpeg.org/releases/ffmpeg-6.0.tar.xz |

The static libraries in these builds (for example x264, x265, LAME, libvpx,
libaom, dav1d, libass and FreeType) are listed in the build information with
their licences. Their sources are linked from https://ffmpeg.org/download.html
and from each builder's page. Freaky IPTV is not affiliated with the FFmpeg
project or these builders.

### VLC media player / LibVLC 3.0.23

The LibVLC compatibility helper ships a reduced plugin set: only the modules
of its headless HTTP-to-MPEG-TS pipeline (`scripts/libvlc-plugins.cjs`). The
exact list is in `licenses/vlc/PLUGINS.txt`. GPL-only encoders and decoders
(x264, x265, faad, mad, a52, dca, libmpeg2), disc access, Lua, TLS, user
interfaces and video output are removed.

- macOS: libraries and plugins copied unmodified from the official VLC 3.0.23
  disk images `vlc-3.0.23-arm64.dmg` and `vlc-3.0.23-intel64.dmg`,
  https://download.videolan.org/pub/videolan/vlc/3.0.23/macosx/ (SHA-256
  pinned in `scripts/prepare-macos-libvlc.cjs`).
- Windows: `VideoLAN.LibVLC.Windows 3.0.23` NuGet package,
  https://www.nuget.org/packages/VideoLAN.LibVLC.Windows/3.0.23.
- Licence: LGPL-2.1-or-later (`libvlc`, `libvlccore` and most modules);
  GPL-2.0-or-later for the plugin set as built (see GPL components).
- Source: https://download.videolan.org/pub/videolan/vlc/3.0.23/vlc-3.0.23.tar.xz.
  Third-party libraries built into the plugins are listed under `contrib/src`
  in that archive; VideoLAN mirrors their source archives at
  https://download.videolan.org/pub/contrib/.

### LibVLCSharp 3.9.7

- Licence: LGPL-2.1-or-later (`licenses/libvlcsharp/LGPL-2.1.txt`).
- Source: https://code.videolan.org/videolan/LibVLCSharp,
  https://www.nuget.org/packages/LibVLCSharp/3.9.7.
- LibVLCSharp is loaded as a separate `LibVLCSharp.dll` assembly by the helper
  and can be replaced with a compatible build.

### .NET 8 runtime

The LibVLC helper (Windows and macOS) and the Windows DPAPI migration helper
are self-contained .NET 8 applications.

- Licence: MIT, with the third-party notices in
  `licenses/dotnet/dotnet-runtime/THIRD-PARTY-NOTICES.TXT`. The exact runtime
  version is in `licenses/dotnet/dotnet-runtime/VERSION`.
- Source: https://github.com/dotnet/runtime.
- Windows only: System.Security.Cryptography.ProtectedData 8.0.0 (MIT),
  https://www.nuget.org/packages/System.Security.Cryptography.ProtectedData/8.0.0.

### Liquid Glass UI

The player bar renderer bundles core WebGL2 engine modules copied from Liquid
Glass UI by Bilal Abdullah Gürşen.

- Licence: MIT (`licenses/liquid-glass/LICENSE.txt`).
- Source: https://github.com/bilalgursen/liquid-glass.

## npm packages

The main process ships the production dependencies in `package-lock.json`. The
renderer bundle includes the renderer packages and small runtime helpers from
the Vite and Rolldown build tools. Licence texts are in `licenses/npm/<package>@<version>/`.

| Package | Licence | Used in | Source |
| --- | --- | --- | --- |
| `@derhuerst/http-basic@8.2.4` | MIT | main process | https://github.com/derhuerst/http-basic |
| `@types/node@10.17.60` | MIT | main process | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/HEAD/types/node |
| `agent-base@6.0.2` | MIT | main process | https://github.com/TooTallNate/node-agent-base |
| `argparse@2.0.1` | Python-2.0 | main process | https://github.com/nodeca/argparse |
| `buffer-from@1.1.2` | MIT | main process | https://github.com/LinusU/buffer-from |
| `builder-util-runtime@9.7.0` | MIT | main process | https://github.com/electron-userland/electron-builder/tree/HEAD/packages/builder-util-runtime |
| `caseless@0.12.0` | Apache-2.0 | main process | https://github.com/mikeal/caseless |
| `concat-stream@2.0.0` | MIT | main process | https://github.com/maxogden/concat-stream |
| `debug@4.4.3` | MIT | main process | https://github.com/debug-js/debug |
| `electron-updater@6.8.11` | MIT | main process | https://github.com/electron-userland/electron-builder/tree/HEAD/packages/electron-updater |
| `env-paths@2.2.1` | MIT | main process | https://github.com/sindresorhus/env-paths |
| `es6-promise@4.2.8` | MIT | renderer | https://github.com/stefanpenner/es6-promise |
| `events@3.3.0` | MIT | renderer | https://github.com/Gozala/events |
| `ffmpeg-static@5.3.0` | GPL-3.0-or-later | main process | https://github.com/eugeneware/ffmpeg-static |
| `fs-extra@10.1.0` | MIT | main process | https://github.com/jprichardson/node-fs-extra |
| `graceful-fs@4.2.11` | ISC | main process | https://github.com/isaacs/node-graceful-fs |
| `hls.js@1.7.5` | Apache-2.0 | renderer | https://github.com/video-dev/hls.js |
| `http-response-object@3.0.2` | MIT | main process | https://github.com/ForbesLindesay/http-response-object |
| `https-proxy-agent@5.0.1` | MIT | main process | https://github.com/TooTallNate/node-https-proxy-agent |
| `inherits@2.0.4` | ISC | main process | https://github.com/isaacs/inherits |
| `js-yaml@4.3.2` | MIT | main process | https://github.com/nodeca/js-yaml |
| `jsonfile@6.2.1` | MIT | main process | https://github.com/jprichardson/node-jsonfile |
| `lazy-val@1.0.5` | MIT | main process | https://github.com/develar/lazy-val |
| `lodash.escaperegexp@4.1.2` | MIT | main process | https://github.com/lodash/lodash |
| `lodash.isequal@4.5.0` | MIT | main process | https://github.com/lodash/lodash |
| `mpegts.js@1.8.2` | Apache-2.0 | renderer | https://github.com/xqq/mpegts.js |
| `ms@2.1.3` | MIT | main process | https://github.com/vercel/ms |
| `parse-cache-control@1.0.1` | BSD-3-Clause | main process | https://github.com/roryf/parse-cache-control |
| `progress@2.0.3` | MIT | main process | https://github.com/visionmedia/node-progress |
| `react@19.3.1` | MIT | renderer | https://github.com/facebook/react/tree/HEAD/packages/react |
| `react-dom@19.3.1` | MIT | renderer | https://github.com/facebook/react/tree/HEAD/packages/react-dom |
| `readable-stream@3.6.2` | MIT | main process | https://github.com/nodejs/readable-stream |
| `rolldown@1.5.1` | MIT | renderer build helper | https://github.com/rolldown/rolldown/tree/HEAD/packages/rolldown |
| `safe-buffer@5.1.2` | MIT | main process | https://github.com/feross/safe-buffer |
| `sax@1.6.0` | BlueOak-1.0.0 | main process | https://github.com/isaacs/sax-js |
| `saxes@6.0.0` | ISC | renderer | https://github.com/lddubeau/saxes |
| `scheduler@0.28.0` | MIT | renderer | https://github.com/facebook/react/tree/HEAD/packages/scheduler |
| `semver@7.8.6` | ISC | main process | https://github.com/npm/node-semver |
| `string_decoder@1.1.1` | MIT | main process | https://github.com/nodejs/string_decoder |
| `tiny-typed-emitter@2.1.0` | MIT | main process | https://github.com/binier/tiny-typed-emitter |
| `typedarray@0.0.6` | MIT | main process | https://github.com/substack/typedarray |
| `universalify@2.0.1` | MIT | main process | https://github.com/RyanZim/universalify |
| `util-deprecate@1.0.2` | MIT | main process | https://github.com/TooTallNate/util-deprecate |
| `vite@8.4.4` | MIT | renderer build helper | https://github.com/vitejs/vite/tree/HEAD/packages/vite |
| `xmlchars@2.2.0` | MIT | renderer | https://github.com/lddubeau/xmlchars |

`npm run check:notices` fails when this table no longer matches the lockfile.
