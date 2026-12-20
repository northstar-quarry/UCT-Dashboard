// QA pass 1 (2026-12-20): on touch the Today panel header's metric title, universe chip and info dot were 20 px tall
// finger targets (measured in the app's WebKit emulation on iPhone /breadth: 119x20, 51x20, 20x20). Each grows a
// pseudo-element hit area to the 44 px floor in the touch tier, so nothing drawn moves.
//
// ⛔ Structural: jsdom applies no stylesheet. The rendered boxes are measured by the lane V sweep
// (qa-pass-1 PROBE_JS, which counts an absolute ::after as the hit box).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(process.cwd(), 'src', 'pages', 'breadth', 'today')
const css = (f) => readFileSync(join(DIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
const touchBlocks = (s) => [...s.matchAll(/@media \(max-width: 1024px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1]).join(' ')

describe('Breadth Today header controls reach the touch floor', () => {
  it('title and universe chip: a 44 px tall hit area, no wider than the control', () => {
    const t = touchBlocks(css('IntradayGrid.module.css'))
    expect(t).toMatch(/\.quietBtn, \.uniChip \{ position: relative; \}/)
    expect(t).toMatch(/\.quietBtn::after, \.uniChip::after \{ content: ''; position: absolute; left: 0; right: 0; top: 50%; height: var\(--tap-min\);/)
  })

  it('info dot: 44 px tall, 32 px wide', () => {
    const t = touchBlocks(css('InfoDot.module.css'))
    expect(t).toMatch(/\.dot \{ position: relative; \}/)
    expect(t).toMatch(/\.dot::after \{ content: ''; position: absolute;[^}]*width: 32px; height: var\(--tap-min\);/)
  })
})
