// THE RANGE PRESS TIMING PAGE MUST NEVER SHIP: it answers every /api/* with a 404 and exposes `window.__rangePress`.
// `vite build` takes index.html as its single input; only vite.config.rangepress.mjs builds this page, into its own folder.
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (f) => readFileSync(resolve(appDir, f), 'utf8')

describe('the range press timing page is dev-only', () => {
  it('vite.config.js declares NO rollupOptions.input, so only index.html is built', () => {
    expect(read('vite.config.js')).not.toMatch(/rollupOptions\s*:\s*\{[^}]*input/s)
  })
  it('the entry exists in source and index.html never references it', () => {
    expect(existsSync(resolve(appDir, 'rangepress-harness.html'))).toBe(true)
    expect(read('index.html')).not.toContain('rangepress-harness')
    expect(read('index.html')).not.toContain('testing/rangePress')
  })
  it('its own config builds into a folder of its own, never the app dist', () => {
    expect(read('vite.config.rangepress.mjs')).toMatch(/outDir: process\.env\.RANGEPRESS_OUT \|\| 'dist-rangepress'/)
  })
})
