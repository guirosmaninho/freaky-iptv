# Windows and macOS distribution

## Creating a full release

From the repository root, run:

```powershell
.\build-windows-release.cmd
```

This script installs the dependencies pinned in `package-lock.json` and then runs `npm run release:win`.

That command runs unit and host tests, lint, the TypeScript/Vite build, publishes the self-contained .NET helpers, runs the E2E tests, builds both Windows packages, and verifies the packaged app (see [Package verification](#package-verification)).

The final artifacts are written to `release/`:

- `Freaky-IPTV-<version>-Portable-x64.exe`: portable app, no installation required.
- `Freaky-IPTV-Setup-<version>-x64.exe`: installer with Desktop and Start Menu shortcuts.

End users do not need Node.js, .NET, VLC, or FFmpeg. On a clean 64-bit Windows installation, simply open the portable executable or run the installer. Playlists and EPG guides still require an Internet connection.

To build and verify only the packages without running the full quality suite:

```powershell
npm run package:win
```

## Build machine requirements

- Windows x64.
- Node.js >=24.15 <25 and npm (see `.nvmrc`). `npm ci` stops on other versions.
- .NET 8 SDK x64.
- Internet access on the first install/build to restore npm packages, NuGet packages, electron-builder tools and the pinned FFmpeg binaries.
- A local, unsynced folder for the checkout. iCloud Drive (Desktop and Documents) and similar sync clients create `name 2` duplicates and evict files during builds. Packaging excludes such duplicates, but builds can still pick up stale or missing files.

For macOS, the build machine requires macOS, Node.js >=24.15 <25, the .NET 8 SDK, and the Xcode command line tools. The pipeline also prepares the matching FFmpeg binary for each architecture, including when both targets are built on the same Mac. The command below produces a DMG and a ZIP containing the app for each architecture:

```sh
npm run release:mac
```

To build and verify only the macOS packages (DMG and ZIP) without running the full release suite:

```sh
npm run package:mac
```

Artifacts are written to `release/`:

- `Freaky-IPTV-<version>-mac-x64.dmg` for Intel Macs;
- `Freaky-IPTV-<version>-mac-arm64.dmg` for Apple Silicon Macs;
- `Freaky-IPTV-<version>-mac-x64.zip` and `Freaky-IPTV-<version>-mac-arm64.zip`: no-install app archives to extract and open. App data continues to be stored in the standard Application Support folder.

Local and fork builds use an ad hoc signature by default. Official builds can enable Developer ID signing and notarization as described below. Packaging checks the bundle identifier, version, architecture and signature in the DMG, ZIP and build output. On a matching Mac, the verifier also runs the LibVLC pipeline check and the `--self-test` of both the build output and the freshly extracted ZIP. Cross-builds still need a matching Mac for these checks.

### Opening the portable macOS app

1. Download the ZIP for your Mac from a trusted release. Keep the ZIP in a local folder such as Downloads. If iCloud Drive syncs Desktop or Documents, avoid extracting the app there. You can store the compressed ZIP in a synced folder.
2. Double-click the ZIP in Finder. Quit any running copy of Freaky IPTV before opening the extracted app. The portable copy uses the same Application Support profile as the installed app.
3. If Finder shows an empty or incomplete app, extract the original ZIP again in a fresh local folder. If macOS reports a damaged app or an invalid signature, stop and check the download against the published checksum. Keep Gatekeeper enabled. See [Apple’s guidance for opening apps](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/26/mac/26).

Developers with a checkout can extract a trusted archive from the project root using the following command. Replace the filename with your ZIP. The script uses `ditto`, checks the bundle metadata and signature, and prints the path to a new folder’s app under Downloads. It neither replaces an existing copy nor launches the app. Ad hoc verification checks integrity only.

```sh
node scripts/extract-macos-portable.cjs "$HOME/Downloads/Freaky-IPTV-1.3.3-mac-arm64.zip"
```

## Releasing for both platforms

With the GitHub CLI authenticated (`gh auth login`), run:

```sh
npm run release:all
```

This command checks that you are on a clean `main` that matches `origin/main`, then triggers the manual `Release` workflow for `main`. The workflow refuses any other branch. It stops before building when the `v<version>` tag or release already exists. To replace the assets of an existing release on purpose, run `npm run release:all -- --allow-replace` (workflow input `allow_replace`).

The workflow validates and uploads one renderer build, then packages Windows x64, macOS Intel and macOS Apple Silicon in parallel. The Intel build runs its packaged self-test and LibVLC pipeline check on macos-15-intel. Each target restores its native helper cache or rebuilds on a miss; the cache key contains the .NET SDK version and the helper and pruning sources. The publish job runs in the `release` environment. It writes `SHA256SUMS`, records a GitHub build provenance attestation for every artifact and then creates the release. The optional workflow input `skip_e2e` defaults to false. Set it only for a commit whose Electron tests already passed. Package verification still runs for every target. The workflow preserves the version; update `package.json` and `package-lock.json` before running it.

To check a downloaded artifact against its provenance:

```sh
gh attestation verify Freaky-IPTV-<version>-mac-arm64.dmg --repo guirosmaninho/freaky-iptv
```

All workflow actions are pinned to commit SHAs with the release tag in a comment. Dependabot proposes updates for npm, NuGet, GitHub Actions and the website Docker images.

### Recommended repository settings

These settings live in the GitHub repository configuration and are not changed by the workflows:

- **Immutable releases**: enable them so a published release's assets and tag cannot be replaced. `allow_replace` then only works for draft releases.
- **`release` environment**: add required reviewers and limit deployment branches to `main`. Move the signing secrets from repository secrets into this environment and add `environment: release` to the build job when you do, so only approved runs can read them.
- **Branch and tag rules**: protect `main` (required CI checks, no force pushes) and restrict creation of `v*` tags to maintainers.
- **Actions**: allow only GitHub-owned actions and set the default `GITHUB_TOKEN` permission to read-only.

## Versions and updates

Before each publication, update `version` in `package.json` and `package-lock.json`. Both `appId` and the NSIS identity remain stable, so an installer with a higher version upgrades the existing installation without erasing user settings.

Update `RELEASE_NOTES.md` with the release changes before creating the release. The package bundles these notes so they can be shown after upgrading, even without a GitHub connection.

The main process, shortcuts, window, and file metadata use the name `Freaky IPTV`; `electron.exe` is not distributed as the application name. The logo `public/cat_icon.png` is converted into a Windows icon and embedded in the executable, installer, and shortcuts.

The app checks for a new version on startup and repeats the check every six hours until an update is detected. When an update is found, it shows a notice above Settings that opens the About section. On Windows, the user starts the download and confirms installation in About. The portable edition is replaced in the same directory when the app restarts. On macOS, the user opens the release page from About to download the appropriate DMG. Each GitHub Release should include the NSIS installer, its `.blockmap`, `latest.yml`, the portable executable, and both macOS DMGs. Keep `build.appId` stable after the first publication.

## Credential migration on Windows and macOS

This release writes credentials through Electron safeStorage in the main process. It reads the unversioned `safeStorage:` format used by 1.3.x, older Windows DPAPI ciphertext, the Windows `fallback:` AES format, and historical plaintext URLs. A successful migration atomically rewrites settings with `v2:safeStorage:` values. Windows packages retain the self-contained `dpapi-helper.exe` so users can still recover older data under their original Windows account. Password-encrypted backups remain portable across machines and platforms.

M3U and Xtream snapshots in SQLite use AES-256-GCM with a fresh key per save. Electron protects each key with safeStorage. On the first launch, the app encrypts existing M3U caches for all saved profiles, checkpoints the SQLite write-ahead log and retires the old `cache/snapshot.json` in the active data directory. If the OS credential store is locked, unlock it and relaunch the app to retry. New snapshots are never saved as plaintext. Older backup copies and separate legacy data directories remain unchanged and may still contain private stream URLs.

Before upgrading past the transitional release on Windows, open it under the original account, verify the saved playlists and guides, then export a password-encrypted backup. Users who skip the transitional release and still have raw DPAPI data can install that release on the original machine, export the backup, then upgrade and import it. An existing password-encrypted backup can be imported directly.

For the following release, record the published transitional version and its download link in the upgrade instructions. Test a direct upgrade from an unmigrated Windows fixture and the backup recovery path. Then remove the DPAPI reader and `dpapi-helper/`, the `build:dpapi-helper` script and its call in `build:native:win`, and the DPAPI entry in `build.win.signExts`. Remove its dependency audit from `.github/workflows/ci.yml`, its path from the release cache key, its package-verifier assertions, stale ignore rules and the corresponding distribution-test expectations. Bump the native cache key version and inspect the unpacked Windows package to confirm the binary is absent. Preserve the LibVLC helper build and the portable backup tests.

## Package verification

`npm run verify:package:win` and `npm run verify:package:mac -- <arch>` run after every packaging command. They check:

- the Electron fuses below, read from the packaged Electron binary;
- the `licenses` folder against its manifest;
- the FFmpeg executable against its pinned SHA-256;
- that the LibVLC plugin folder contains only allow-listed modules;
- the LibVLC pipeline (`scripts/check-libvlc-runtime.cjs`): the packaged helper converts local MPEG-TS fixtures (MPEG-2 video with AC-3 audio, H.264 with AAC) into MPEG-TS with AAC audio;
- a startup smoke test: the app runs with `--self-test`, creates its own temporary profile, waits for the renderer and prints `{"selfTest":"ok","version":"<version>"}`.

The verifiers start the app and helpers without signing, GitHub or npm credentials and without `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE` or `FREAKYIPTV_*` variables. Packaged builds ignore the E2E and data-directory overrides, so Playwright E2E runs only against the development build.

## Electron fuses

`build.electronFuses` in `package.json` flips these fuses in the packaged Electron binary before signing:

| Fuse | Value | Effect |
| --- | --- | --- |
| `runAsNode` | off | `ELECTRON_RUN_AS_NODE` cannot turn the app into a Node.js interpreter |
| `enableNodeOptionsEnvironmentVariable` | off | `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS` are ignored |
| `enableNodeCliInspectArguments` | off | `--inspect` flags and `SIGUSR1` cannot attach a debugger |
| `onlyLoadAppFromAsar` | on | Electron loads only `app.asar` |
| `enableEmbeddedAsarIntegrityValidation` | on | `app.asar` must match the hash embedded at packaging time |
| `grantFileProtocolExtraPrivileges` | off | `file://` pages get no extra privileges |
| `enableCookieEncryption` | on | the cookie store is encrypted with the OS key (one-way change) |

The packaged app also quits when started with `--remote-debugging-port` or `--remote-debugging-pipe`. Development builds (`npm run dev`, E2E) use the unmodified Electron from `node_modules`.

## Third-party components and licences

[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists every shipped component with its version, licence and source location. `npm run check:notices` (also in CI and the release workflow) fails when the npm part no longer matches `package-lock.json`; update the table after dependency upgrades.

Each package contains a `licenses` folder (`Contents/Resources/licenses` on macOS, `resources\licenses` on Windows). `scripts/collect-licenses.cjs` builds it during staging from the files that ship: Electron and Chromium licences, every npm package in the main process and renderer bundle, the FFmpeg licence and build information, GPL and LGPL texts, the LibVLC plugin list and the .NET runtime notices. The .NET notices are copied from the NuGet cache right after `dotnet publish` into `native-runtime/<runtime>/licenses`, so cached native builds keep them. Texts that the upstream packages do not ship are kept in `build-resources/licenses`.

- **FFmpeg** comes from ffmpeg-static release `b6.1.1`. `scripts/prepare-ffmpeg.cjs` downloads the archive, README and licence for the target, checks each against the SHA-256 values in `scripts/ffmpeg-runtime.cjs` and stops on any mismatch. It does not use the package's own installer. `node scripts/prepare-ffmpeg.cjs --verify <runtime>` checks an existing binary. To move to another release, download its assets, compare them with the release's published digests and update all four hashes per platform.
- **LibVLC** keeps only the plugins of the helper's pipeline (`scripts/libvlc-plugins.cjs`): loopback HTTP input, the demuxers and packetizers for broadcast streams, avcodec and LGPL audio decoders, the AAC transcode chain, the MPEG-TS muxer and HTTP or standard-output delivery. GPL-only encoders and decoders, disc access, Lua, TLS, interfaces and outputs are removed on both platforms. A required module missing upstream stops the build. After changing the list, run `npm run build:host` and `npm run check:libvlc`.
- The bundle contains GPL software: every FFmpeg build and the VLC plugin set (its avcodec plugin links a GPL-enabled FFmpeg). THIRD_PARTY_NOTICES.md states this and how to obtain the corresponding source.
- The Apple Silicon FFmpeg in ffmpeg-static `b6.1.1` is FFmpeg 6.0 configured with `--enable-nonfree`, and `ffmpeg -L` reports it as not legally redistributable. Replace it with a GPL build before distributing Apple Silicon packages widely.

## Dependency overrides

`overrides` in `package.json` forces patched versions of build-time packages that electron-builder and its tools pull in:

| Override | Reason |
| --- | --- |
| `minimatch@>=7.0.0 <11.0.10` → `11.0.10` | Fixes the regular-expression denial-of-service advisories in older minimatch releases. `@electron/universal` declares `^9.0.3` and reports an invalid peer; it is only used for universal macOS builds, which this project does not produce. |
| `tar@^7` → `8.1.0` | Replaces the tar 7 releases flagged by `npm audit` in electron-builder's tool chain (added for 1.2.2). |
| `@electron/asar` → `4.3.4` | Uses one asar release for packaging and integrity hashing across electron-builder's packages; older releases pulled in audited glob versions. |
| `rimraf` → `6.1.4` | Replaces older rimraf releases whose glob and inflight dependencies are flagged or deprecated. |
| `semver@>=6.0.0 <6.3.2` → `6.3.2`, `semver@>=7.0.0 <7.8.6` → `7.8.6` | Fix GHSA-rfgr-cjwv-66j6 in semver ranges used by build tools and electron-updater. |

Remove an override once every dependent package requires a fixed version, then confirm `npm audit --audit-level=low` stays clean.

## Code signing

Builds are unsigned on Windows and ad hoc signed on macOS unless signing credentials are configured. Unsigned packages trigger SmartScreen and Gatekeeper warnings, and electron-updater cannot verify the publisher of an unsigned Windows update. It then relies only on the SHA-512 in `latest.yml`, which comes from the same GitHub release. Sign official releases on both platforms; set the repository variables below so that a missing secret fails the release instead of producing unsigned packages.

The release workflow accepts signing credentials only in the packaging step for the corresponding OS. Builds without signing inputs use unsigned Windows executables and ad hoc macOS signatures. A partial set of signing inputs fails packaging. To require production signing even if a secret is removed, set the GitHub Actions repository variable `REQUIRE_WINDOWS_CODE_SIGNING` or `REQUIRE_MACOS_CODE_SIGNING` to `true`.

| Platform | GitHub Actions repository secrets | Value |
| --- | --- | --- |
| Windows certificate | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Base64-encoded PFX and its password |
| macOS Developer ID | `CSC_LINK`, `CSC_KEY_PASSWORD` | Base64-encoded Developer ID Application P12 containing its private key, and its password |
| Apple notarization with a team API key | `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | Complete multiline P8 private key, key ID and issuer ID |
| Apple notarization with an Apple ID | `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Account email, app-specific password and developer team ID |

Select one Apple notarization method together with the Developer ID certificate. The workflow writes the P8 to a private temporary file and removes it when packaging finishes. Local builds take an absolute P8 file path in `APPLE_API_KEY`. Local `WIN_CSC_LINK` and `CSC_LINK` can also be certificate file paths. [Electron notarization documentation](https://github.com/electron/notarize)

For local unsigned checks, start a shell without signing inputs and run `npm run package:win` on Windows or `npm run package:mac:arm64` on Apple Silicon. For a signed build, load the platform credentials above from your local secret store, set `REQUIRE_CODE_SIGNING=true` in the same shell and run the same package command. Use `npm run package:mac:x64` on Intel. To verify existing packages separately, use the commands below.

```powershell
$env:REQUIRE_CODE_SIGNING = "true"
npm run verify:package:win
```

```sh
REQUIRE_CODE_SIGNING=true npm run verify:package:mac -- arm64
```

Windows strict verification checks Authenticode on the installed app, FFmpeg, both native helpers, the installer and the portable executable. macOS strict verification checks the unpacked app and both archived copies with codesign and Gatekeeper. The Windows integration uses the certificate signing route. A SignPath account, signing policy and approval integration would be a separate provider configuration.
