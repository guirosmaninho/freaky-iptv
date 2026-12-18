## What's new

- **Local playlists and guides**: in **Settings → Sources**, choose an M3U playlist or an XMLTV guide (including `.gz`) from your computer with **Choose file…**, or drag the file into the window.
- **Manage groups and parental lock**: in **Live TV → Manage groups**, hide and reorder groups, and hide channels from a channel's **…** menu. Set a parental PIN in **Settings → Privacy** to lock groups and channels. Repeated wrong PINs lock entry for a short time.
- **Keyboard**: press **?** to see every keyboard shortcut. Type a channel number to switch to it. Fast arrow-key zapping now tunes only the channel you stop on.
- **Player options**: the **More options (`…`)** menu adds audio and subtitle tracks, picture size (fit, fill or stretch), a sleep timer and a mini player. The player asks before changing channel during a recording, and shows **Reconnecting recording…** while a recording recovers.
- **TV Guide**: select a programme to see its details. Rows are more compact, and the columns read **Next / After that / Later**.
- **Clearer errors**: the playback bar shows **Playback failed** with a details panel. Download problems now explain the cause: the source could not be reached, access was denied, or the file was too large.
- **Reduced visual effects**: turn off translucency and animations in **Settings → Appearance**.
- **Faster synchronisation**: playlists and guides download compressed and are not downloaded again when unchanged. The channel cache loads faster, and failed downloads retry at growing intervals.
- **Accurate statistics**: viewing time no longer counts while the computer sleeps, and older history is pruned efficiently.
- **Interface**: app dialogs replace the system confirmation windows. Labels, keyboard focus and screen reader announcements are improved, and English copy uses British spelling. Recordings show the date and size in your language, and **Move to Trash** asks first.
- **Security**: the app now loads from a private `app://` origin with stricter Electron settings. Recordings never pass the provider address to FFmpeg, and backups, local files and older saved data are validated more strictly.
- **Updated components**: Electron 45.8, React 19.3 and electron-updater 6.8.11. Packages include third-party licence notices, and their contents and startup are checked automatically before release.

## Downloads

- **Windows x64**: installer or portable EXE.
- **macOS Apple Silicon**: ARM64 DMG or portable ZIP.
- **macOS Intel**: x64 DMG or portable ZIP.

Local and unsigned macOS builds use an ad hoc signature without Apple notarization, so macOS may ask you to choose **Open Anyway** in **System Settings → Privacy & Security** on first launch unless Developer ID signing and notarization are configured.
