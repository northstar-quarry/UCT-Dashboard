// (2026-12-12, plan V1) the app's own vite config for `tools/multi_pane_switch_timing.py`'s dev server. QuickJS is left out
// of the dependency pre-bundle by the app's own config now (`vite.config.js::optimizeDeps`). Its own cache directory, so the
// app's shared pre-bundle is never rewritten.
import base from './vite.config.js'

export default {
  ...base,
  cacheDir: '.vite-multipane-timing',
  // node_modules here is a junction to another checkout: the wasm is served from its real path, outside this root
  server: { ...(base.server || {}), fs: { ...((base.server && base.server.fs) || {}), strict: false } },
}
