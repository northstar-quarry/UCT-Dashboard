// The build's iOS 16.0 regex floor (app/scripts/oldSafariRegexFloor.mjs): the detector, the plugin, and its wiring.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lookbehindSites, bundleOffenders, oldSafariRegexFloor, ALLOWED_CHUNKS } from '../../scripts/oldSafariRegexFloor.mjs'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const NOT_BEHIND = '(?' + '<!'
const BEHIND = '(?' + '<='

describe('the iOS 16.0 regex floor in the build', () => {
  it('sees both lookbehinds, as esbuild ships them (inside a string handed to new RegExp)', () => {
    expect(lookbehindSites(`const a=new RegExp("${NOT_BEHIND}\\\\bnot )\\\\bonly\\\\b","i")`)).toHaveLength(1)
    expect(lookbehindSites(`x.split(new RegExp("${BEHIND}[.!?;])\\\\s+"))`)).toHaveLength(1)
    expect(lookbehindSites(`a="${NOT_BEHIND}x)";b="${BEHIND}y)"`).map((s) => s.index)).toEqual([3, 14])
  })
  it('CONTROL: a named group, a lookahead and plain code are not one', () => {
    expect(lookbehindSites('/(?<year>\\d{4})-(?<month>\\d\\d)/')).toEqual([])
    expect(lookbehindSites('/a(?=b)|c(?!d)/')).toEqual([])
    expect(lookbehindSites('if (a?.b < c) d = (e ? f : g)')).toEqual([])
  })
  it('names the offending chunks of a bundle, and skips assets and allowed chunks', () => {
    const bundle = {
      'assets/ok-1.js': { type: 'chunk', name: 'ok', code: 'export const a = /x(?=y)/' },
      'assets/bad-2.js': { type: 'chunk', name: 'bad', code: `export const b = new RegExp("${NOT_BEHIND}a)b")` },
      'assets/style.css': { type: 'asset', source: `${NOT_BEHIND}a)` },
      'assets/prose-3.js': { type: 'chunk', name: 'prose', code: `export const doc = "${BEHIND}…) is a lookbehind"` },
    }
    expect(Object.keys(bundleOffenders(bundle))).toEqual(['assets/bad-2.js', 'assets/prose-3.js'])
    expect(Object.keys(bundleOffenders(bundle, { prose: 'help text that spells the construct' }))).toEqual(['assets/bad-2.js'])
  })
  it('the plugin FAILS the build on one, naming the chunk, and passes a clean bundle', () => {
    const plugin = oldSafariRegexFloor()
    const errors = []
    const ctx = { error: (m) => { errors.push(m); throw new Error(m) } }
    expect(() => plugin.generateBundle.call(ctx, {}, { 'assets/a.js': { type: 'chunk', name: 'a', code: 'export const a = 1' } })).not.toThrow()
    expect(() => plugin.generateBundle.call(ctx, {}, { 'assets/fold-9.js': { type: 'chunk', name: 'fold', code: `new RegExp("${NOT_BEHIND}\\\\bnot )only")` } })).toThrow(/assets\/fold-9\.js/)
    expect(errors[0]).toMatch(/iOS 16\.0 to 16\.3/)
  })
  it('nothing is allowed to carry one today', () => {
    expect(Object.keys(ALLOWED_CHUNKS)).toEqual([])
  })
  it('⛔ the build is wired to it: the app bundle AND the worker bundles', () => {
    const cfg = fs.readFileSync(path.join(APP, 'vite.config.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(/import\s*\{\s*oldSafariRegexFloor\s*\}\s*from\s*'\.\/scripts\/oldSafariRegexFloor\.mjs'/.test(cfg)).toBe(true)
    expect(/\n\s*plugins:\s*\[[^\]]*oldSafariRegexFloor\(\)/.test(cfg), 'the app bundle no longer runs the floor').toBe(true)
    expect(/worker:\s*\{[\s\S]{0,400}?plugins:\s*\(\)\s*=>\s*\[[^\]]*oldSafariRegexFloor\(\)/.test(cfg), 'the worker bundles no longer run the floor').toBe(true)
  })
})
