## What's new

- **Xtream Codes & Catch-up** — add Xtream Codes accounts in **Settings → Sources** with connection testing, connection-limit warnings, automatic XMLTV EPG (with optional custom override), and **TV Guide → Catch-up** playback with pause and free seeking when supported by your provider.
- **Automatic playback recovery & quality fallback** — automatically steps through available engines (`Direct → FFmpeg → LibVLC`) and remembers the best working engine per channel while respecting manual pins. In **Settings → Playback**, automatic quality can fall back to a lower quality or backup variant on failed or stalling streams, and automatic reconnection recovers interrupted live streams.
- **Volume normalization** — optional loudness peak compression for supported HLS and MPEG-TS streams in **Settings → Playback**.
- **Customizable Home & Continue watching** — reorder or hide sections from **Home → Customize home**, resume recordings and archived programmes from your last position, and view **Up next on favourites**, **Starting soon**, and **Frequently watched**.
- **Player bar & fullscreen improvements** — added the **More options (`…`)** menu (screenshot, recording, playback statistics, and Watch two channels) directly to the compact bar with a centered stop control at every window size, channel-name priority on narrow windows, and direct collapse from native fullscreen back to the playback bar.
- **Reminders & TV Guide recovery** — fixed programme reminders when an alert is scheduled inside its lead time, opens alerts in their original playlist, and keeps the last usable guide with an XMLTV-only retry when a refresh fails.
- **Playback statistics & encrypted storage** — filter **Statistics** by playlist, channel, and local date with buffering and failed-start metrics; encrypts local playlist caches and upgrades saved credentials to OS-backed protection (on Windows, open this version under your original Windows account and export a password-protected backup before moving to another computer).

## Downloads

- **Windows x64** — installer or portable EXE.
- **macOS Apple Silicon** — ARM64 DMG or portable ZIP.
- **macOS Intel** — x64 DMG or portable ZIP.

Local and unsigned macOS builds use an ad hoc signature without Apple notarization, so macOS may ask you to choose **Open Anyway** in **System Settings → Privacy & Security** on first launch unless Developer ID signing and notarization are configured.
