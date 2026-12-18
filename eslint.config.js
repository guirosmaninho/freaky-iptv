import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const hostRules = {
  // An empty catch must say why the error is ignored.
  'no-empty': ['error', { allowEmptyCatch: false }],
  // Host validators deliberately reject control characters in paths and text.
  'no-control-regex': 'off',
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
}

export default defineConfig([
  globalIgnores([
    'dist', 'node_modules', 'native-runtime', 'native-runtime-package', 'src/components/liquid-glass/**',
    '.test-dist*', 'release', 'artifacts', 'output', 'website', 'libvlc-proxy-helper/bin', 'libvlc-proxy-helper/obj',
    'dpapi-helper/bin', 'dpapi-helper/obj',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    // Electron main process, Node scripts, Node tests and Playwright specs.
    files: ['main.cjs', 'historyStorage.cjs', 'electron/**/*.cjs', 'scripts/**/*.{cjs,js,mjs}', 'e2e/**/*.cjs', 'tests-node/**/*.cjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      sourceType: 'commonjs',
      globals: globals.node,
    },
    rules: hostRules,
  },
  {
    // The sandboxed preload runs with browser globals and a limited require.
    files: ['preload.cjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.browser, require: 'readonly', process: 'readonly' },
    },
    rules: hostRules,
  },
  {
    // Playwright evaluates these callbacks inside the renderer.
    files: ['e2e/**/*.cjs'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
])
