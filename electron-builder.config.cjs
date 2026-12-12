// Loaded through package.json's build.extends by the builder CLI and npm scripts.
// Keep secrets in the environment so effective-config files contain no credentials.
module.exports = function configureSigning({
  platform = process.argv.includes('--win') ? 'win32' : process.argv.includes('--mac') ? 'darwin' : process.platform,
  env = process.env
} = {}) {
  const win = { forceCodeSigning: false };
  const mac = { identity: '-', forceCodeSigning: false, hardenedRuntime: false, notarize: false };
  const requireSigning = env.REQUIRE_CODE_SIGNING === 'true';
  if (platform === 'win32') {
    // CSC_LINK and CSC_KEY_PASSWORD also work for existing Windows build machines.
    const link = env.WIN_CSC_LINK ?? env.CSC_LINK;
    const password = env.WIN_CSC_KEY_PASSWORD ?? env.CSC_KEY_PASSWORD;
    if (requireSigning || link || password) {
      if (!link || !password) throw new Error('Windows signing requires a certificate link and its password.');
      win.forceCodeSigning = true;
    }
  }
  if (platform === 'darwin') {
    const appleId = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
    const apiKey = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
    const requested = ['CSC_LINK', 'CSC_KEY_PASSWORD', ...appleId, ...apiKey].some(key => env[key]);
    if (requireSigning || requested) {
      if (!env.CSC_LINK || !env.CSC_KEY_PASSWORD) throw new Error('macOS signing requires CSC_LINK and CSC_KEY_PASSWORD.');
      // Match the precedence used by electron-builder's notarytool integration.
      const credentials = env.APPLE_ID || env.APPLE_APP_SPECIFIC_PASSWORD ? appleId : apiKey;
      if (!credentials.every(key => env[key])) {
        throw new Error(`macOS notarization requires ${credentials.join(', ')}.`);
      }
      delete mac.identity; // Select the Developer ID Application identity from the imported keychain.
      Object.assign(mac, {
        type: 'distribution',
        forceCodeSigning: true,
        hardenedRuntime: true,
        entitlements: 'build-resources/entitlements.mac.plist',
        entitlementsInherit: 'build-resources/entitlements.mac.plist',
        notarize: true
      });
    }
  }
  return { win, mac };
};
