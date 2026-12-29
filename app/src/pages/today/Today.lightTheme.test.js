// @vitest-environment node
// QA pass 3 (2026-12-21): with the Light theme, the phone top bar kept its dark material under the theme's dark title
// ("Today", "Journal"... unreadable) and Today's cards kept the dark-only Signature card under the theme's dark text.
// Since 2026-12-28 the bar is every theme's own surface, so it needs no rule of its own for Light.
// jsdom computes no cascade from CSS modules, so the rail reads the two rules; the live check is the QA pass-3 harness.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const TODAY = strip(fs.readFileSync(path.join(HERE, 'Today.module.css'), 'utf8'))
const NAV = strip(fs.readFileSync(path.join(HERE, '../../components/MobileNav.module.css'), 'utf8'))

const lightRule = (css, cls) => {
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(css))) {
    const sel = m[1]
    if (/:global\(\[data-theme='light'\]\)/.test(sel) && new RegExp(`\\.${cls}\\b`).test(sel)) return m[2]
  }
  return null
}

describe('the Light theme repaints the dark-only surfaces under its dark text', () => {
  it("the phone top bar is the theme's own surface, solid and over a blur", () => {
    const grounds = [...NAV.matchAll(/\.topBar \{([^{}]*)\}/g)].map((m) => /background:\s*([^;]+);/.exec(m[1])?.[1]).filter(Boolean)
    expect(grounds).toEqual(['var(--bg-surface)', 'color-mix(in srgb, var(--bg-surface) 96%, transparent)'])
    expect(lightRule(NAV, 'topBar')).toBeNull()
  })
  it("Today's cards and Customize sit on the theme surface", () => {
    expect(lightRule(TODAY, 'card')).toMatch(/background:\s*var\(--bg-surface/)
    expect(lightRule(TODAY, 'customize')).toMatch(/background:\s*var\(--bg-surface/)
  })
  it('CONTROL: the Signature card stays the default', () => {
    expect(TODAY).toMatch(/\.card \{[^}]*background: var\(--signature-card/)
  })
})
