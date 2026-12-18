// Literals shared by several host modules. Keep provider-facing values stable:
// some IPTV providers allow or block clients by their User-Agent.

const DISCORD_CLIENT_ID = '1514411481259577364';
const DISCORD_DEFAULT_ICON_URL = `https://cdn.discordapp.com/app-icons/${DISCORD_CLIENT_ID}/a9d1b783394865061c51ccf5b9e56338.png`;

const USER_AGENTS = Object.freeze({
  // Native players and provider streams.
  vlc: 'VLC/3.0.18 LibVLC/3.0.18',
  // Playlist, guide and Xtream API text downloads.
  source: 'FreakyIPTV/1.0',
  // Channel artwork for the operating system media controls.
  artwork: 'FreakyIPTV/1.2 (+https://github.com/guirosmaninho/freaky-iptv)',
  // Discord application metadata lookup.
  discordApi: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  github: version => `Freaky-IPTV/${version}`
});

const REVIEW_ID_PATTERN = /^(weekly|monthly|annual):[A-Za-z0-9._-]{1,48}$/;
const isReviewId = value => typeof value === 'string' && REVIEW_ID_PATTERN.test(value);

const LIMITS = Object.freeze({
  textDownloadBytes: 150 * 1024 * 1024,
  decompressedTextBytes: 150 * 1024 * 1024,
  settingsPayloadBytes: 1024 * 1024,
  cachePayloadBytes: 256 * 1024 * 1024,
  historyPayloadBytes: 32 * 1024 * 1024,
  urlLength: 8192,
  redirects: 5
});

module.exports = { DISCORD_CLIENT_ID, DISCORD_DEFAULT_ICON_URL, LIMITS, REVIEW_ID_PATTERN, USER_AGENTS, isReviewId };
