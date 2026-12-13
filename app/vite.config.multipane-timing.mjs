// (2026-12-12, plan V1) the app's own vite config for `tools/multi_pane_switch_timing.py`'s dev server, with QuickJS's
// packages left out of the dependency pre-bundle: pre-bundled, the release variant's wasm resolves to the dev server's HTML
// page and the script sandbox never loads. Its own cache directory, so the app's shared pre-bundle is never rewritten.
import base from './vite.config.js'

const QUICKJS = ['quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-sync']
export default {
  ...base,
  cacheDir: '.vite-multipane-timing',
  // node_modules here is a junction to another checkout: the wasm is served from its real path, outside this root
  server: { ...(base.server || {}), fs: { ...((base.server && base.server.fs) || {}), strict: false } },
  optimizeDeps: { ...(base.optimizeDeps || {}), exclude: [...((base.optimizeDeps && base.optimizeDeps.exclude) || []), ...QUICKJS] },
}
