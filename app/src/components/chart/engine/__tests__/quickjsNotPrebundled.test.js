// @vitest-environment node
// ⭐ (2026-12-21) QUICKJS IS NEVER PRE-BUNDLED, in the app's own vite config and in every config built on it.
//
// ⚰️ Pre-bundled into `node_modules/.vite/deps`, QuickJS's emscripten module asks for its `.wasm` beside that bundle,
// where there is none; the dev server answers with `index.html` and the sandbox aborts ("expected magic word 00 61 73 6d,
// found 3c 21 64 6f"). Every JavaScript indicator on every DEV page, the headless `/r/chart` route included, then said
// "UCT is running this script" for ever, and every Deepvue picture program drew nothing. A production build serves the
// wasm as an asset and was never affected, so nothing but this rail stands between a config edit and a blind dev lane.
// The picture half: `tools/chart_parity_draws_cases.json` (`js_script_draws_line_label_table`).
import { describe, it, expect } from 'vitest'
import appConfig from '../../../../../vite.config.js'
import timingConfig from '../../../../../vite.config.multipane-timing.mjs'

const QUICKJS = ['quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-sync']
const excludeOf = (cfg) => ((cfg && cfg.optimizeDeps && cfg.optimizeDeps.exclude) || [])

describe('QuickJS stays out of the dependency pre-bundle', () => {
  it('in the app config', () => {
    for (const pkg of QUICKJS) expect(excludeOf(appConfig)).toContain(pkg)
  })

  it('and in the multi-pane timing config, which inherits it', () => {
    for (const pkg of QUICKJS) expect(excludeOf(timingConfig)).toContain(pkg)
  })

  it('and the release variant the sandbox loads is the one excluded', async () => {
    // the package the JavaScript lane actually imports: excluding another variant would exclude nothing
    const fs = await import('node:fs')
    const path = await import('node:path')
    const lane = path.resolve(__dirname, '../jsLane/jsSandbox.js')
    const src = fs.readFileSync(lane, 'utf8')
    expect(src).toContain('@jitl/quickjs-wasmfile-release-sync')
  })
})
