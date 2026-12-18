import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultNavigationState, loadChannelDensity, loadNavigationState, saveChannelDensity, saveNavigationState,
  validateNavigationState, type NavigationStorage
} from '../src/services/navigationState';

const memoryStorage = () => {
  const values = new Map<string, string>();
  const storage: NavigationStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
  return { values, storage };
};

test('validates restored navigation state and applies bounds', () => {
  assert.deepEqual(validateNavigationState(null, 'News'), defaultNavigationState('News'));
  assert.deepEqual(validateNavigationState({
    searchText: 'x'.repeat(300), selectedCategory: '', scrollTop: 1e12, reminderLeadMinutes: '5'
  }), { searchText: 'x'.repeat(256), selectedCategory: 'All channels', scrollTop: 10_000_000, reminderLeadMinutes: 10 });
  assert.equal(validateNavigationState({ scrollTop: -4, reminderLeadMinutes: 30 }).scrollTop, 0);
  assert.equal(validateNavigationState({ reminderLeadMinutes: 30 }).reminderLeadMinutes, 30);
});

test('round-trips state per view and tolerates broken or unavailable storage', () => {
  const { values, storage } = memoryStorage();
  saveNavigationState(storage, 'guide', { searchText: 'news', selectedCategory: 'Sport', scrollTop: 40, reminderLeadMinutes: 15 });
  assert.deepEqual(loadNavigationState(storage, 'guide'), { searchText: 'news', selectedCategory: 'Sport', scrollTop: 40, reminderLeadMinutes: 15 });
  assert.deepEqual(loadNavigationState(storage, 'live', 'Films'), defaultNavigationState('Films'));
  values.set('freaky-navigation:v1:live', '{broken');
  assert.deepEqual(loadNavigationState(storage, 'live'), defaultNavigationState());
  assert.deepEqual(loadNavigationState(null, 'live'), defaultNavigationState());
  const throwing: NavigationStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
  assert.doesNotThrow(() => saveNavigationState(throwing, 'live', defaultNavigationState()));
  assert.equal(loadChannelDensity(throwing, 'live'), 'comfortable');
  assert.doesNotThrow(() => saveChannelDensity(throwing, 'live', 'large'));
});

test('stores channel density per view', () => {
  const { storage } = memoryStorage();
  assert.equal(loadChannelDensity(storage, 'favorites'), 'comfortable');
  saveChannelDensity(storage, 'favorites', 'compact');
  assert.equal(loadChannelDensity(storage, 'favorites'), 'compact');
  assert.equal(loadChannelDensity(storage, 'live'), 'comfortable');
});
