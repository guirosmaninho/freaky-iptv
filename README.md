<p align="center">
  <img src="public/cat_icon.png" alt="" width="84" height="84">
</p>

<h1 align="center">Freaky IPTV</h1>

<p align="center">
  A free, open-source desktop player for watching live TV from your own IPTV playlist.
</p>

<p align="center">
  <strong><a href="https://github.com/guirosmaninho/freaky-iptv/releases/latest">Download the app</a></strong>
  ·
  <a href="https://freakyiptv.guirosmaninho.com/">Official website</a>
</p>

<p align="center">
  <a href="https://github.com/guirosmaninho/freaky-iptv/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/guirosmaninho/freaky-iptv?label=release"></a>
  <img alt="Platforms: Windows x64 and macOS Intel and Apple Silicon" src="https://img.shields.io/badge/platform-Windows%20x64%20%7C%20macOS%20Intel%20%26%20Apple%20Silicon-0078d4.svg">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
</p>

<p align="center">
  <a href="https://github.com/guirosmaninho/freaky-iptv/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/guirosmaninho/freaky-iptv/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/guirosmaninho/freaky-iptv/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/guirosmaninho/freaky-iptv/main"></a>
  <img alt="Electron 45" src="https://img.shields.io/badge/Electron-45-47848f.svg">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61dafb.svg">
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-3178c6.svg">
  <img alt="Node.js 24.15" src="https://img.shields.io/badge/Node.js-24.15-339933.svg">
  <img alt=".NET 8" src="https://img.shields.io/badge/.NET-8-512bd4.svg">
</p>

[![Freaky IPTV home screen with favourite channels, recent activity and a monthly viewing review](website/assets/app-previews/home-1440.webp)](website/assets/app-previews/home-1440.webp)

## Get started

1. Pick a package from the [latest release](https://github.com/guirosmaninho/freaky-iptv/releases/latest).
2. Open **Settings → Sources**. Choose **M3U / XMLTV** for a playlist and optional guide, or **Xtream Codes** for a server address, username and password. Choose **Test connection**, then **Synchronize now**.
3. Open **Live TV** to browse your channels or **TV Guide** to see what’s on.

| Platform | Downloads |
| :--- | :--- |
| Windows x64 | Installer or portable `.exe` |
| macOS Apple Silicon | `arm64` DMG or ZIP |
| macOS Intel | `x64` DMG or ZIP |

For installation help, including the first launch on macOS, see the [distribution guide](DISTRIBUTION.md). Freaky IPTV does not supply channels, playlists, programme guides or subscriptions.

## Explore the app

[![Live TV browser with channel artwork, favourites, categories and search](website/assets/app-previews/live-1440.webp)](website/assets/app-previews/live-1440.webp)

| TV Guide | Viewing statistics |
| :--- | :--- |
| [![Programme schedule with a channel list and time grid](website/assets/app-previews/guide-1440.webp)](website/assets/app-previews/guide-1440.webp) | [![Viewing statistics with watch time, session counts and activity charts](website/assets/app-previews/stats-1440.webp)](website/assets/app-previews/stats-1440.webp) |

Browse favourites and recent channels, set programme reminders, and review your viewing activity. The player supports HLS and MPEG-TS, with FFmpeg and LibVLC compatibility modes, Picture-in-Picture, frame capture and recording. Discord Rich Presence is optional.

- Save named playlists with their own programme guides in **Settings → Sources**.
- Xtream uses the provider’s XMLTV guide unless you enter an override. The connection test shows account status, expiry and connection limits. Use HTTPS when available.
- Open **TV Guide → Catch-up** to browse completed programmes within each channel’s archive window. Playback depends on the provider retaining both the programme and its listing. You can pause and seek in the archive. Recording and watching two channels are available in live mode.
- Automatic playback tries Direct, FFmpeg and LibVLC when available. Choose an engine in the expanded player to pin it for the channel. Choose **Automatic** to clear that pin and follow the default in **Settings → Playback**.
- In **Settings → Playback**, automatic quality can switch to a lower variant or a backup after failed playback or repeated stalls. The player remembers the working variant for 24 hours. Select a quality manually to keep it until you choose **Automatic**. Smart engine selection remembers successful engines independently for each stream.
- Automatic reconnection retries interrupted live video after one and three seconds. The retry budget replenishes after 90 seconds of stable playback. Volume normalization is optional and compresses loud peaks on supported HLS and MPEG-TS streams. Native remote media files retain their original audio.
- **Home → Customize home** lets you move or hide each section. Resume recordings and archived programmes, check upcoming favourites and reminders, or revisit your most watched channels. Resume positions stay on this device.
- Keep the app running for reminders. If you request an alert inside its lead time, it appears immediately. Allow system notifications for alerts outside the app. A failed TV guide update keeps the last usable guide and offers a retry.
- **Statistics** filters by playlist, channel and local date. The playback panel compares time spent waiting for video and counts failed starts separately from watch history. Clearing history also clears saved positions and failed starts.
- Expand the player to pause the live stream, rewind within the available buffer, or return to live.
- Select **Watch two channels** in the player to choose a second channel and select which one you hear. The second player uses direct streams and requires a provider connection for each channel.
- See the release notes on the first launch after upgrading.

## Privacy and support

The app keeps viewing history and recordings on your device and uses system-backed encryption for source credentials. Anonymous usage statistics and crash reports are strictly **opt-in** (off by default, offered once on first launch, and toggleable anytime in **Settings → Privacy** with a live payload preview — never sending playlist/EPG URLs, channel names, viewing history, IPs or device IDs). See the [privacy policy](https://freakyiptv.guirosmaninho.com/privacy). Use a password-encrypted backup to move your settings between devices.

For reproducible bugs, [open a GitHub issue](https://github.com/guirosmaninho/freaky-iptv/issues/new). Keep private playlist and guide links, credentials and viewing data out of public reports. To report a vulnerability, follow the [security policy](SECURITY.md).

<details>
<summary>Local data folders</summary>

| Platform | Data folder |
| :--- | :--- |
| Windows | `%LOCALAPPDATA%\FreakyIPTV` |
| macOS | `~/Library/Application Support/FreakyIPTV` |

</details>

## Develop

Use Node.js `>=24.15 <25` (`.nvmrc`; `npm ci` refuses other versions) with npm and the .NET 8 SDK for your build machine’s architecture. On macOS, install the Xcode command line tools. Keep the checkout out of iCloud-synced folders such as Desktop or Documents: sync creates `name 2` duplicates and evicts files during builds.

```sh
git clone https://github.com/guirosmaninho/freaky-iptv.git
cd freaky-iptv
npm ci
npm run dev
```

The development command builds the renderer and starts Vite and Electron. It builds the .NET helpers and the LibVLC runtime only when their sources changed; set `FREAKYIPTV_FORCE_NATIVE_BUILD=1` to rebuild them.

| Command | What it checks |
| :--- | :--- |
| `npm test` | Unit and Electron host tests |
| `npm run lint` | ESLint |
| `npm run build:renderer` | TypeScript and renderer build |
| `npm run test:e2e` | Electron flows |
| `npm run check:notices` | Third-party notices match the lockfile |
| `npm run check:libvlc` | LibVLC helper pipeline with the pruned plugin set |

To run unit tests next to another run, compile into a separate folder: `FREAKYIPTV_TEST_DIST=.test-dist-mine npm test` (the folder must be inside the repository).

See the [architecture guide](docs/architecture.md), [CI workflow](.github/workflows/ci.yml), and [build and release instructions](DISTRIBUTION.md).

[MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
