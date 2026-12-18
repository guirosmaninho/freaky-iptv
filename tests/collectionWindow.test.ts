import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateCollectionWindow, getCollectionColumns } from '../src/services/collectionWindow';

test('derives columns from the available width', () => {
  assert.equal(getCollectionColumns(0, 200), 1);
  assert.equal(getCollectionColumns(Number.NaN, 200), 1);
  assert.equal(getCollectionColumns(1000, 200, 14), 4);
  assert.equal(getCollectionColumns(1000, 0, 0), 1000);
});

test('renders the visible rows plus overscan for a large grid', () => {
  const result = calculateCollectionWindow({
    itemCount: 150_000, columns: 4, itemHeight: 100, gap: 10, scrollTop: 11_000, viewportHeight: 550, overscanRows: 2
  });
  assert.equal(result.rowCount, 37_500);
  assert.equal(result.totalHeight, 37_500 * 110 - 10);
  assert.deepEqual(result.rows.map(row => row.row), [98, 99, 100, 101, 102, 103, 104, 105, 106]);
  assert.deepEqual(result.rows[2], { row: 100, top: 11_000, startIndex: 400, endIndex: 404 });
});

test('clamps scrolling and keeps the focused row and its neighbours mounted', () => {
  const result = calculateCollectionWindow({
    itemCount: 10, columns: 3, itemHeight: 50, scrollTop: 99_999, viewportHeight: 60, overscanRows: 0, focusedIndex: 0
  });
  assert.deepEqual(result.rows.map(row => row.row), [0, 1, 2, 3]);
  assert.deepEqual(result.rows.at(-1), { row: 3, top: 150, startIndex: 9, endIndex: 10 });
  const empty = calculateCollectionWindow({ itemCount: 0, itemHeight: 50, scrollTop: 10, viewportHeight: 100, focusedIndex: 3 });
  assert.deepEqual(empty, { totalHeight: 0, rowCount: 0, rows: [] });
});
