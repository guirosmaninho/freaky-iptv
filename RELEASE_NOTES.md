## Fixes and improvements

- **TV guide** now refreshes expired listings even when the channel list is up to date or you start watching as soon as the app opens. If the guide source goes offline, the app keeps valid cached listings and retries when automatic refresh is enabled.
- **XMLTV support** now matches channels by their playlist guide name and reads schedules with minute-precision times or missing time zones. When a programme has no end time, the guide uses the start of the next programme on that channel.
- **Discord Rich Presence** now updates the shared title when the guide recovers or the next programme starts. Long titles and logo URLs no longer prevent the update.
- **Player controls** now hide again after entering fullscreen on macOS. The recording button also shows when an MKV is being finalised and becomes available again once the file is ready.
- **Build tools** now use patched versions of four dependencies used to build and test the app.

Discord can show the current programme when programme sharing is enabled and the guide source provides a listing for that time.

## Downloads

- **Windows x64** — installer or portable EXE.
- **macOS Apple Silicon** — ARM64 DMG or portable ZIP.
- **macOS Intel** — x64 DMG or portable ZIP.
