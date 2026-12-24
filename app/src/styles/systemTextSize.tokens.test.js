// The system text-size block in tokens.css (uct-ios bridge v8 `text-size`, lib/systemTextSize.js) restates each type
// token's base size, because CSS cannot read a custom property's previous value. This holds every restated base equal
// to the token's own declaration, desktop and phone tier both, so changing a token without its scaled twin goes red.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const CSS = readFileSync(join(__dirname, 'tokens.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
const SCALED = ['--text-xs', '--text-sm', '--text-base', '--text-md', '--text-lg', '--text-xl', '--text-2xl', '--text-3xl', '--text-read']

/** name -> px in the first block that starts at `from` and ends at its closing brace. */
function block(from) {
  const at = CSS.indexOf(from)
  expect(at, from).toBeGreaterThan(-1)
  const body = CSS.slice(CSS.indexOf('{', at) + 1, CSS.indexOf('}', at))
  const out = {}
  for (const m of body.matchAll(/(--text-[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}

const rootTokens = block(':root {')
const phoneAt = CSS.indexOf('@media (max-width: 640px) {\n  :root {')
const phoneTokens = (() => {
  expect(phoneAt).toBeGreaterThan(-1)
  const body = CSS.slice(CSS.indexOf(':root {', phoneAt))
  return block(body.slice(0, body.indexOf('}') + 1))
})()
const scaledAt = CSS.indexOf(':root[data-text-scale] {')
const scaled = block(':root[data-text-scale] {')
const scaledPhone = (() => {
  const at = CSS.indexOf('@media (max-width: 640px) {\n  :root[data-text-scale] {')
  expect(at, 'the phone tier of the scaled block').toBeGreaterThan(scaledAt)
  return block(CSS.slice(CSS.indexOf(':root[data-text-scale] {', at)).slice(0, 400))
})()

const base = (v) => Number(/^calc\(([\d.]+)px \* var\(--uct-text-scale, 1\)\)$/.exec(v)?.[1])

describe('tokens.css: the system text-size block', () => {
  it('scales every type token, from the token\'s own size', () => {
    expect(Object.keys(scaled).sort()).toEqual([...SCALED].sort())
    for (const t of SCALED) expect(base(scaled[t]), t).toBe(Number.parseFloat(rootTokens[t]))
  })

  it('the phone tier scales from the phone comfort sizes', () => {
    expect(Object.keys(scaledPhone).sort()).toEqual(Object.keys(phoneTokens).sort())
    for (const [t, v] of Object.entries(phoneTokens)) expect(base(scaledPhone[t]), t).toBe(Number.parseFloat(v))
  })

  it('comes after both blocks it restates (a later rule of equal weight wins inside the phone tier)', () => {
    expect(scaledAt).toBeGreaterThan(phoneAt)
  })
})
