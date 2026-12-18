const INVALID_SOURCE = 'Invalid Xtream source.';
const INVALID_RESPONSE = 'Invalid Xtream response.';

function baseUrl(source) {
  const url = typeof source?.serverUrl === 'string' && source.serverUrl.length <= 8192 && URL.parse(source.serverUrl);
  const credentials = [source?.username, source?.password];
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || /[?#\x00-\x1f\x7f]/.test(source.serverUrl) ||
      credentials.some(value => typeof value !== 'string' || value.length > 1024 || !value.trim() || !value.isWellFormed() ||
        value === '.' || value === '..' || /[\x00-\x1f\x7f]/.test(value))) {
    throw new TypeError(INVALID_SOURCE);
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function validateXtreamSource(source) {
  baseUrl(source);
  if (!['ts', 'm3u8'].includes(source.container)) throw new TypeError(INVALID_SOURCE);
}

function apiUrl(source, endpoint, action) {
  const base = baseUrl(source);
  const query = new URLSearchParams({ username: source.username, password: source.password });
  if (action) query.set('action', action);
  return `${base}/${endpoint}?${query}`;
}

function xmltvUrl(source) {
  return apiUrl(source, 'xmltv.php');
}

function streamPath(source, kind) {
  return `${baseUrl(source)}/${kind}/${encodeURIComponent(source.username)}/${encodeURIComponent(source.password)}`;
}

function numericId(value) {
  return (typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,20}$/.test(value) ? String(value) : '';
}

function liveUrl(source, streamId) {
  if (!numericId(streamId)) throw new Error('Invalid Xtream stream.');
  return `${streamPath(source, 'live')}/${streamId}.${source.container === 'ts' ? 'ts' : 'm3u8'}`;
}

function providerTimezone(value) {
  if (typeof value === 'string' && value.length <= 100) {
    try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
    catch { /* Missing or invalid provider time zones default to UTC. */ }
  }
  return 'UTC';
}

function archiveUrl(source, streamId, startUtc, durationMinutes) {
  if (!numericId(streamId) || !Number.isSafeInteger(durationMinutes) || durationMinutes < 1 ||
      typeof startUtc !== 'string' || !/(Z|[+-]\d\d:\d\d)$/i.test(startUtc) || !Number.isFinite(Date.parse(startUtc))) {
    throw new Error('Invalid Xtream programme.');
  }
  // The XMLTV instant is absolute. Xtream accepts a server wall time with minute
  // precision and no offset. Never apply the playback machine's local offset.
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: providerTimezone(source.account?.timezone), hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  const { year, month, day, hour, minute } = Object.fromEntries(
    formatter.formatToParts(new Date(startUtc)).map(part => [part.type, part.value])
  );
  return `${streamPath(source, 'timeshift')}/${durationMinutes}/${year}-${month}-${day}:${hour}-${minute}/${streamId}.ts`;
}

function parseXtreamJson(text) {
  try {
    return JSON.parse(String(text).trim());
  } catch {
    // JSON syntax errors can include a fragment of the response, which often
    // echoes both credentials.
    throw new Error('Could not read Xtream data.');
  }
}

async function requestText(source, downloadText, action) {
  const url = apiUrl(source, 'player_api.php', action);
  try {
    return await downloadText(url);
  } catch {
    // Network errors can include the complete request URL.
    throw new Error('Could not read Xtream data.');
  }
}

async function request(source, downloadText, action) {
  return parseXtreamJson(await requestText(source, downloadText, action));
}

function count(value) {
  const number = Number(numericId(value));
  return Number.isSafeInteger(number) ? number : 0;
}

async function testXtream(source, downloadText) {
  const data = await request(source, downloadText);
  const user = data?.user_info;
  if (![1, '1', true].includes(user?.auth)) throw new Error('Xtream authentication failed.');
  const expiry = count(user.exp_date);
  const expDate = expiry > 0 && expiry <= 8_640_000_000_000 ? expiry : null;
  const status = ['Active', 'Disabled', 'Expired', 'Banned'].find(item =>
    typeof user.status === 'string' && item.toLowerCase() === user.status.toLowerCase());
  return {
    status: expDate && expDate <= Date.now() / 1000 ? 'Expired' : status || (user.status ? 'Unknown' : 'Active'),
    expDate, maxConnections: count(user.max_connections), activeCons: count(user.active_cons),
    timezone: providerTimezone(data.server_info?.timezone)
  };
}

function safeMetadata(source, value, artwork = false) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const text = value.trim();
  let decoded;
  try { decoded = decodeURIComponent(text); } catch { decoded = text; }
  if (/(?:username|password|token|key|auth|signature)=|\/(?:live|timeshift|series|movie)\//i.test(decoded)) return '';
  for (const secret of [source.username, source.password]) {
    if (decoded.includes(secret) && (secret.length >= 4 || decoded.split(/[/?&=\s]+/).includes(secret))) return '';
  }
  if (!artwork) return /https?:\/\//i.test(decoded) ? '' : text;
  const url = URL.parse(text);
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
}

// Large providers return tens of megabytes of JSON. The host runs this pure
// transform in a worker thread (see xtreamWorker.cjs).
function buildXtreamChannels(source, categoriesText, streamsText) {
  const categories = parseXtreamJson(categoriesText);
  const streams = parseXtreamJson(streamsText);
  if (!Array.isArray(categories) || !Array.isArray(streams)) throw new Error(INVALID_RESPONSE);
  const groups = new Map();
  for (const category of categories) {
    const id = numericId(category?.category_id);
    if (id) groups.set(id, safeMetadata(source, category.category_name));
  }
  const channels = [];
  const seen = new Set();
  for (const stream of streams) {
    const streamId = numericId(stream?.stream_id);
    if (!streamId || seen.has(streamId)) continue;
    seen.add(streamId);
    const categoryId = numericId(stream.category_id);
    const epgChannelId = safeMetadata(source, stream.epg_channel_id);
    const tvArchive = count(stream.tv_archive) === 1 ? 1 : 0;
    // The provider's channel number drives numeric zapping, as tvg-chno does for M3U.
    const channelNumber = count(stream.num);
    channels.push({
      id: `xtream-${streamId}`, streamId, categoryId, epgChannelId, tvgId: epgChannelId,
      name: safeMetadata(source, stream.name) || `#${streamId}`,
      groupTitle: groups.get(categoryId) || '',
      logoUrl: safeMetadata(source, stream.stream_icon, true),
      duration: -1, attributes: channelNumber > 0 ? { 'stream-id': streamId, 'tvg-chno': String(channelNumber) } : { 'stream-id': streamId },
      streamUrl: liveUrl(source, streamId), tvArchive,
      tvArchiveDuration: tvArchive ? count(stream.tv_archive_duration) : 0
    });
  }
  return channels;
}

async function loadXtream(source, downloadText, { buildChannels = buildXtreamChannels } = {}) {
  const account = await testXtream(source, downloadText);
  if (account.status !== 'Active') throw new Error('The Xtream account is inactive.');
  const [categoriesText, streamsText] = await Promise.all([
    requestText(source, downloadText, 'get_live_categories'),
    requestText(source, downloadText, 'get_live_streams')
  ]);
  const channels = await buildChannels(source, categoriesText, streamsText);
  return { channels, account };
}

module.exports = { testXtream, loadXtream, buildXtreamChannels, liveUrl, archiveUrl, xmltvUrl, validateXtreamSource };
