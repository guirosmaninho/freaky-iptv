import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const readProjectFile = (fileName: string) => readFileSync(join(process.cwd(), fileName), 'utf8');
// The player's leaf hooks live next to it; read them together with the component.
const readPlayerSources = () => [
  'src/components/VideoPlayer.tsx',
  'src/hooks/usePlayerNativeFullscreen.ts',
  'src/hooks/usePlayerPlaybackStats.ts'
].map(readProjectFile).join('\n');

test('keeps player presentation state local and settles fullscreen from the native event', () => {
  const appSource = readProjectFile('src/App.tsx');
  const playerSource = readPlayerSources();

  assert.doesNotMatch(appSource, /isPlayerExpanded/);
  assert.match(playerSource, /collapseRequest: number/);
  assert.match(playerSource, /onWindowFullscreenChange\(settleFullscreenTransition\)/);
  assert.doesNotMatch(playerSource, /setIsFullscreen\(active\);\s*}\s*catch/);
  assert.match(playerSource, /statsTickInFlightRef/);
});

test('keeps decoded video geometry stable with WebGL2 liquid glass and no HUD backdrop-filter', () => {
  const css = readProjectFile('src/index.css');
  const playerSource = readProjectFile('src/components/VideoPlayer.tsx');
  const videoRule = css.match(/\.player-video\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  const finalHudRule = css.slice(css.lastIndexOf('.hud-glass-layer {'));

  assert.match(videoRule, /transition:\s*none/);
  assert.doesNotMatch(videoRule, /transition:\s*all/);
  assert.match(css, /\.player-video--immersive[\s\S]*image-rendering:\s*auto/);
  assert.doesNotMatch(css, /\.player-video--immersive[\s\S]*image-rendering:\s*high-quality/);
  assert.match(finalHudRule, /backdrop-filter:\s*none/);
  assert.match(finalHudRule, /-webkit-backdrop-filter:\s*none/);
  assert.doesNotMatch(css, /\.hud-glass-layer\s*\{[^}]*liquid-glass-refraction/);
  assert.doesNotMatch(css, /@supports\s*\([^)]*liquid-glass-refraction[^)]*\)\s*\{[^@]*\.hud-glass-layer/);
  assert.match(playerSource, /from '\.\/liquid-glass\/glass-layer'/);
  assert.match(playerSource, /<GlassLayer[\s\S]*backdrop="#player-container"/);
});

test('does not fight the decoder with gap seeks during startup or display changes', () => {
  const playerSource = readProjectFile('src/components/VideoPlayer.tsx');
  const mainSource = readProjectFile('main.cjs');

  assert.match(playerSource, /!hasStartedPlayback \|\| video\.readyState < HTMLMediaElement\.HAVE_CURRENT_DATA/);
  assert.match(playerSource, /video\.currentTime !== prevTime && video\.paused/);
  assert.match(playerSource, /\}, 1000\);/);
  assert.match(mainSource, /backgroundThrottling:\s*process\.platform !== 'darwin'/);
});

test('keeps full history rewrites and analytics out of the zapping path', () => {
  const sessionSource = readProjectFile('src/hooks/useWatchSession.ts').replace(/\r\n/g, '\n');
  const preloadSource = readProjectFile('preload.cjs');
  const mainSource = readProjectFile('main.cjs');
  const finalizeStart = sessionSource.indexOf('export function finalizeActiveSession');
  const finalizeEnd = sessionSource.indexOf('export function createWatchSession', finalizeStart);
  const finalizeSource = sessionSource.slice(finalizeStart, finalizeEnd);

  assert.match(preloadSource, /appendHistory:\s*\(session\)\s*=>\s*ipcRenderer\.invoke\('append-history', session\)/);
  assert.match(mainSource, /registerTrustedHandle\('append-history'/);
  assert.match(finalizeSource, /bridge\.appendHistory\(completedSession\)/);
  assert.doesNotMatch(finalizeSource, /computeStats\(|saveHistory\(/);
});

test('keeps the active channel update urgent while history review data is deferred', () => {
  const appSource = readProjectFile('src/App.tsx').replace(/\r\n/g, '\n');
  const sessionSource = readProjectFile('src/hooks/useWatchSession.ts');
  const playChannelStart = appSource.indexOf('const playChannel = useCallback');
  const playChannelEnd = appSource.indexOf('\n  const playArchive =', playChannelStart);
  const playChannelSource = appSource.slice(playChannelStart, playChannelEnd);

  assert.match(sessionSource, /onHistoryChange: history => startTransition\(\(\) => setWatchHistory\(history\)\)/);
  assert.match(playChannelSource, /const previousSessionSave = endCurrentSessionRef\.current\(\);/);
  assert.ok(
    playChannelSource.indexOf('setActiveChannel(playbackChannel)') < playChannelSource.indexOf('await previousSessionSave'),
    'The active channel should be updated before waiting for history persistence.'
  );
});

test('does not invalidate every inactive channel card when the active channel changes', () => {
  const cardSource = readProjectFile('src/components/ChannelCard.tsx');

  assert.match(cardSource, /!nextProps\.isActive\s*\|\|\s*prevProps\.activeChannelId\s*===\s*nextProps\.activeChannelId/);
  assert.doesNotMatch(cardSource, /&&\s*prevProps\.activeChannelId\s*===\s*nextProps\.activeChannelId\s*&&/);
});

test('passes one stable reminder callback to memoized TV guide rows', () => {
  const appSource = readProjectFile('src/App.tsx');
  const guideSource = readProjectFile('src/components/TvGuideTab.tsx');

  assert.match(appSource, /const handleToggleReminder = useCallback\(/);
  assert.match(guideSource, /const handleRowToggleReminder = useCallback\(/);
  assert.match(guideSource, /onToggleReminder=\{handleRowToggleReminder\}/);
  assert.doesNotMatch(guideSource, /onToggleReminder=\{\(channel, programme\) =>/);
});

test('skips the full Live TV filter scan when no category, search, or favourites filter is active', () => {
  const gridSource = readProjectFile('src/components/LiveGrid.tsx');

  assert.match(gridSource, /if \(!showFavoritesOnly && effectiveSelectedCategory === 'All channels' && !hasSearch\) \{\s*return channels;\s*\}/);
  assert.doesNotMatch(gridSource, /On now|Starting soon|nowOnly|startingSoonMinutes/);
});

test('scopes refreshed playlist rows without baking favourite flags into them', () => {
  const settingsSource = readProjectFile('src/hooks/useSettingsStore.ts');
  const syncSource = readProjectFile('src/hooks/useSourceSync.ts');
  const refreshStart = syncSource.indexOf('const refreshSources = useCallback');
  const refreshEnd = syncSource.indexOf('const loadSelectionCache', refreshStart);
  const refreshSource = syncSource.slice(refreshStart, refreshEnd);

  assert.match(settingsSource, /\[favoriteChannelIds, setFavoriteChannelIds\] = useState<Set<string>>/);
  assert.match(refreshSource, /id: scopePlaylistChannelId\(targetPlaylistId, channel\.id\)/);
  assert.doesNotMatch(refreshSource, /isFavorite/);
});
