import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collapseExactUrlDuplicates } from '../src/services/duplicateDetection';
import type { Channel } from '../src/types';

const channel = (id: string, streamUrl: string, name = 'News HD', tvgId = ''): Channel => ({ id, streamUrl, name, tvgId, logoUrl: '', groupTitle: 'News', duration: -1, attributes: {} });

describe('duplicate detection', () => {
  it('collapses only identical stream URLs and keeps quality variants', () => {
    const result = collapseExactUrlDuplicates([channel('one', 'https://example.test/live'), channel('two', 'https://example.test/live'), channel('three', 'https://example.test/other', 'News 4K')]);
    assert.deepEqual(result.map(item => item.id), ['one', 'three']);
  });

  it('ignores blank stream URLs and trims before comparing', () => {
    const result = collapseExactUrlDuplicates([channel('blank', '  '), channel('one', 'https://example.test/live '), channel('two', 'https://example.test/live')]);
    assert.deepEqual(result.map(item => item.id), ['one']);
  });
});
