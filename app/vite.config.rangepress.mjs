// (2026-12-26) the app's own vite config, building ONE page: `rangepress-harness.html` (the range press timing probe,
// tools/range_press_timing.py). A production build (minified, the app's chunking), into its own folder and cache, so
// the app's dist and pre-bundle are never touched. `vite build` with the app's own config still takes `index.html` alone.
import base from './vite.config.js'

const PROFILE = process.env.RANGEPRESS_PROFILE === '1'
// RANGEPRESS_PROFILE=2: the app unminified over the SHIPPED library (minified, with its build-time edits)
const UNMINIFIED = PROFILE || process.env.RANGEPRESS_PROFILE === '2'
export default {
  ...base,
  // (profile builds only) the library's development build, whose names a CPU profile can read; its build-time edits
  // (scripts/chartLibraryPatch.mjs) target the production file and so do not apply there
  ...(PROFILE ? { plugins: (base.plugins || []).flat().filter((x) => !(x && String(x.name || '').startsWith('uct-chart-library'))), resolve: { ...(base.resolve || {}), alias: [{ find: /^lightweight-charts$/, replacement: new URL('./node_modules/lightweight-charts/dist/lightweight-charts.development.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') }] } } : {}),
  cacheDir: '.vite-rangepress',
  build: {
    ...base.build,
    outDir: process.env.RANGEPRESS_OUT || 'dist-rangepress',
    emptyOutDir: true,
    manifest: false,
    sourcemap: false,
    // RANGEPRESS_PROFILE=1: unminified, so a CPU profile names the library's functions (the timing runs stay minified)
    minify: UNMINIFIED ? false : base.build.minify,
    rollupOptions: { ...base.build.rollupOptions, input: { harness: 'rangepress-harness.html' } },
  },
}
