const assert = require('node:assert/strict');
const test = require('node:test');
const configureSigning = require('../electron-builder.config.cjs');
const { build } = require('../package.json');

test('packaging inherits conditional defaults with no signing credentials', () => {
  assert.equal(build.extends, './electron-builder.config.cjs');
  assert.equal(build.mac.identity, undefined);
  assert.equal(build.win.forceCodeSigning, undefined);
  const mac = configureSigning({ platform: 'darwin', env: { WIN_CSC_LINK: 'windows-only' } }).mac;
  assert.equal(mac.identity, '-');
  assert.equal(mac.hardenedRuntime, false);
  assert.equal(mac.notarize, false);
  assert.equal(configureSigning({ platform: 'win32', env: {} }).win.forceCodeSigning, false);
});

test('macOS selects hardened Developer ID signing for both notarization credential types', () => {
  for (const notarization of [
    { APPLE_API_KEY: 'key-file', APPLE_API_KEY_ID: 'key-id', APPLE_API_ISSUER: 'issuer' },
    { APPLE_ID: 'account', APPLE_APP_SPECIFIC_PASSWORD: 'app-password', APPLE_TEAM_ID: 'team' }
  ]) {
    const env = { CSC_LINK: 'cert-file', CSC_KEY_PASSWORD: 'key-password', ...notarization };
    const { mac } = configureSigning({ platform: 'darwin', env });
    assert.equal(mac.identity, undefined);
    assert.equal(mac.forceCodeSigning, true);
    assert.equal(mac.type, 'distribution');
    assert.equal(mac.hardenedRuntime, true);
    assert.equal(mac.notarize, true);
    assert.equal(mac.entitlements, 'build-resources/entitlements.mac.plist');
    assert.equal(mac.entitlementsInherit, mac.entitlements);
    assert.doesNotMatch(JSON.stringify(mac), /key-password|app-password/);
  }
});

test('macOS rejects partial certificate or notarization configuration', () => {
  for (const env of [
    { REQUIRE_CODE_SIGNING: 'true' },
    { CSC_LINK: 'file' },
    { CSC_LINK: 'file', CSC_KEY_PASSWORD: 'password', APPLE_TEAM_ID: 'team' },
    { CSC_LINK: 'file', CSC_KEY_PASSWORD: 'password', APPLE_API_KEY: 'key-file' }
  ]) {
    assert.throws(() => configureSigning({ platform: 'darwin', env }), /macOS (?:signing|notarization) requires/);
  }
});

test('Windows enables mandatory signing for certificate credentials and rejects partial setup', () => {
  for (const env of [
    { WIN_CSC_LINK: 'file', WIN_CSC_KEY_PASSWORD: 'password' },
    { CSC_LINK: 'file', CSC_KEY_PASSWORD: 'password' }
  ]) {
    assert.deepEqual(configureSigning({ platform: 'win32', env }).win, { forceCodeSigning: true });
  }
  for (const env of [{ WIN_CSC_LINK: 'file' }, { WIN_CSC_KEY_PASSWORD: 'password' }, { REQUIRE_CODE_SIGNING: 'true' }]) {
    assert.throws(() => configureSigning({ platform: 'win32', env }), /Windows signing requires/);
  }
});
