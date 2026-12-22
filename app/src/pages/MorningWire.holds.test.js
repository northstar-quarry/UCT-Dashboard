// QA pass 4 round 2 (2026-12-22): what arrives late at the top of the Wire keeps its room, so it no longer pushes the
// page down (layout shift on a phone profile: 0.33 from the index grid, then 0.10 to 0.13 from the quote).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const jsx = strip(fs.readFileSync(path.join(HERE, 'MorningWire.jsx'), 'utf8'))
const css = strip(fs.readFileSync(path.join(HERE, 'MorningWire.module.css'), 'utf8'))
const gridCss = strip(fs.readFileSync(path.join(HERE, '..', 'components', 'tiles', 'MorningWireIndexes.module.css'), 'utf8'))

describe('the Wire holds the room of what arrives late', () => {
  it('the quote: an empty hold while it loads, gone once it is in, with a real height', () => {
    expect(/\{!quote && <div className=\{styles\.quoteHold\} aria-hidden="true"/.test(jsx), 'the quote no longer holds its room while loading').toBe(true)
    expect(Number(/\.quoteBanner\s*\{[^}]*--quote-room:\s*(\d+)px/.exec(css)?.[1])).toBeGreaterThanOrEqual(90)
    expect(/\.quoteHold\s*\{\s*min-height:\s*var\(--quote-room\)/.test(css), 'the hold no longer reads the one room').toBe(true)
  })
  it('the loaded quote keeps at least the held room, from the same number (a shorter quote gave 8 px back: a 0.06 shift)', () => {
    expect(/\{quote && \(\s*<div className=\{styles\.quoteBody\}>/.test(jsx), 'the loaded quote is no longer inside the floor box').toBe(true)
    expect(/\.quoteBody\s*\{[^}]*min-height:\s*var\(--quote-room\)/.test(css), 'the loaded quote no longer keeps the held room').toBe(true)
    expect(/\.quoteBody\s*\{[^}]*flex-direction:\s*column[^}]*gap:\s*8px/.test(css), 'the quote\'s parts lost the banner\'s column and gap').toBe(true)
  })
  it('the index grid: its held cells add up to what the loaded phone grid measures (72 + 8 + 114 = 194)', () => {
    const base = Number(/\.gridReserve > span\s*\{[^}]*min-height:\s*(\d+)px/.exec(gridCss)?.[1])
    const second = Number(/\.gridReserve > span:nth-child\(n \+ 4\)\s*\{\s*min-height:\s*(\d+)px/.exec(gridCss)?.[1])
    const gap = Number(/\.gridStrip\s*\{[^}]*gap:\s*(\d+)px/.exec(gridCss)?.[1])
    expect([base, gap, second]).toEqual([72, 8, 114])
  })
})
