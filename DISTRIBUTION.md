# Windows and macOS distribution

## Creating a full release

From the repository root, run:

```powershell
.\build-windows-release.cmd
```

This script installs the dependencies pinned in `package-lock.json` and then runs `npm run release:win`.

That command runs unit and host tests, lint, the TypeScript/Vite build, publishes the self-contained .NET helpers, runs the E2E tests, builds both Windows packages, and verifies the packaged app's contents and startup.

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
- Node.js >=24.15 <25 and npm (see `.nvmrc`).
- .NET 8 SDK x64.
- Internet access on the first install/build to restore npm packages, NuGet packages, and electron-builder tools.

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

The app inside the DMG and ZIP uses an ad hoc signature. Packaging verifies the signature in both formats. Distribution does not yet use an Apple Developer ID certificate or Apple notarization. After copying the app to Applications and trying to open it, macOS may ask you to choose **Open Anyway** in **System Settings → Privacy & Security**. See [Apple's instructions](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/26/mac/26).

## Releasing for both platforms

With the GitHub CLI authenticated (`gh auth login`), run:

```sh
npm run release:all
```

This command triggers the manual `Release` workflow: it builds and verifies Windows, macOS Intel, and macOS Apple Silicon on native runners and creates or updates the `v<version>` GitHub release with all artifacts. It does not change the version; update `package.json` and `package-lock.json` before running it.

## Versions and updates

Before each publication, update `version` in `package.json` and `package-lock.json`. Both `appId` and the NSIS identity remain stable, so an installer with a higher version upgrades the existing installation without erasing user settings.

Update `RELEASE_NOTES.md` with the release changes before creating the release. The package bundles these notes so they can be shown after upgrading, even without a GitHub connection.

The main process, shortcuts, window, and file metadata use the name `Freaky IPTV`; `electron.exe` is not distributed as the application name. The logo `public/cat_icon.png` is converted into a Windows icon and embedded in the executable, installer, and shortcuts.

The app checks for a new version on startup and repeats the check every six hours until an update is detected. When an update is found, it shows a notice above Settings that opens the About section. On Windows, the user starts the download and confirms installation in About. The portable edition is replaced in the same directory when the app restarts. On macOS, the user opens the release page from About to download the appropriate DMG. Each GitHub Release should include the NSIS installer, its `.blockmap`, `latest.yml`, the portable executable, and both macOS DMGs. Keep `build.appId` stable after the first publication.

## Code signing

An unsigned release works, but Windows SmartScreen may show a warning. Public signing requires a code signing certificate issued to the application maintainer. That certificate cannot be generated reliably by the project itself.

`electron-builder` uses a certificate automatically when these environment variables are set:

```powershell
$env:CSC_LINK = "C:\path\to\certificate.pfx"
$env:CSC_KEY_PASSWORD = "certificate-password"
npm run release:win
```

You can also provide `CSC_LINK` as a CI secret. Never commit the `.pfx` file or its password to the repository. Newly signed builds may still trigger SmartScreen until the certificate builds reputation.
