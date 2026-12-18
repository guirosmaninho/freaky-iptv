import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_DISPLAY_PREFERENCES,
  findDuplicateQualityKeywords,
  groupPreferenceKey,
  isLocalSourceUrl,
  localSourceDisplayName,
  normalizeDisplayPreferences,
  normalizeQualityMappings,
  validateSourceUrl
} from '../src/services/settingsValidation';

describe('settings validation', () => {
  it('rejects unsupported source URL protocols', () => {
    assert.equal(validateSourceUrl('file:///C:/playlist.m3u', true), 'Only HTTP and HTTPS URLs are supported.');
  });

  it('accepts an empty optional EPG URL', () => {
    assert.equal(validateSourceUrl('', false), null);
  });

  it('accepts a local file only when the host approved that exact URL', () => {
    const approved = 'file:///Users/viewer/Lists/Family%20TV.m3u';
    const options = { isApprovedLocalSource: (url: string) => url === approved };
    assert.equal(validateSourceUrl(approved, true, options), null);
    assert.equal(validateSourceUrl('file:///Users/viewer/other.m3u', true, options), 'Choose the file again to allow access to it.');
    assert.equal(validateSourceUrl(`${approved}?x=1`, true, { isApprovedLocalSource: () => true }), 'Choose the file again to allow access to it.');
    assert.equal(validateSourceUrl(approved, true), 'Only HTTP and HTTPS URLs are supported.');
    assert.equal(isLocalSourceUrl(` ${approved}`), true);
    assert.equal(localSourceDisplayName(approved), 'Family TV.m3u');
    assert.equal(localSourceDisplayName('https://example.com/list.m3u'), '');
  });

  it('applies defaults and bounds to display preferences', () => {
    assert.deepEqual(normalizeDisplayPreferences(undefined), { ...DEFAULT_DISPLAY_PREFERENCES });
    const key = groupPreferenceKey('source-1', 'News');
    assert.equal(key, 'source-1\nNews');
    const result = normalizeDisplayPreferences({
      reduceVisualEffects: 'yes', videoFit: 'stretch',
      hiddenGroupKeys: [key, key, 7, '', 'x'.repeat(601)],
      hiddenChannelIds: Array.from({ length: 20005 }, (_, index) => `source-1:${index}`),
      groupOrder: 'News'
    });
    assert.equal(result.reduceVisualEffects, false);
    assert.equal(result.videoFit, 'contain');
    assert.deepEqual(result.hiddenGroupKeys, [key]);
    assert.equal(result.hiddenChannelIds.length, 20000);
    assert.deepEqual(result.groupOrder, []);
    assert.equal(normalizeDisplayPreferences({ reduceVisualEffects: true, videoFit: 'fill' }).videoFit, 'fill');
  });

  it('drops dangerous quality mapping keys and detects duplicate keywords', () => {
    const mappings = normalizeQualityMappings({
      FHD: 'fhd, 1080p',
      HD: 'hd, 1080p',
      __proto__: 'polluted'
    });

    assert.equal(Object.prototype.hasOwnProperty.call(mappings, '__proto__'), false);
    assert.deepEqual(findDuplicateQualityKeywords(mappings), ['1080p']);
  });
});
