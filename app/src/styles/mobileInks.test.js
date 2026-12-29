// The phone's own words (--m-ink, --m-ink-2, --m-ink-3: styles/mobileTokens.css) on the grounds they stand on, in every theme.
// They default to the Signature inks, which are made for near-black: on a light page the "Offline" line, the first-run cards and
// the Compass sheet's headings read 2.2:1 (2026-12-28).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseColor, resolveVars, signatureThemes } from '../pages/terminal/a11y/__tests__/terminalContrast'
import { contrast, relLum } from './__tests__/contrastMath'

const SRC = join(globalThis.process.cwd(), 'src')
const css = (file) => readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const declared = (sheet, selector) => {
  const at = sheet.indexOf(`${selector} {`)
  return at < 0 ? [] : [...sheet.slice(at, sheet.indexOf('\n}', at)).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])
}
const MOBILE = css('styles/mobileTokens.css')
const rgb = (value, vars) => parseColor(resolveVars(value, vars)).rgb
const isLight = (vars) => relLum(rgb('var(--bg)', vars)) > 0.5

/** Every [theme ink ground ratio] under `least`; `light` = what a light theme changes. */
const under = (light, least = 4.5) => Object.entries(signatureThemes()).flatMap(([name, plain]) => {
  const vars = new Map([...plain, ...declared(MOBILE, ':root'), ...(isLight(plain) ? light : [])])
  return ['--m-ink', '--m-ink-2', '--m-ink-3'].flatMap((ink) => ['--bg', '--bg-surface', '--bg-elevated'].map((ground) => {
    const r = contrast(rgb(`var(${ink})`, vars), rgb(`var(${ground})`, vars))
    return r < least ? `${name} ${ink} on ${ground} ${r.toFixed(2)}` : null
  })).filter(Boolean)
})

describe('the phone\'s own words', () => {
  it('read at 4.5:1 or better on every ground, in every theme', () => {
    expect(Object.values(signatureThemes()).filter(isLight).length).toBeGreaterThan(3)
    expect(under(declared(MOBILE, ":root[data-theme='light']"))).toEqual([])
  })
  it('control: without the light block they do not', () => {
    expect(under([]).some((line) => /^light --m-ink-2 on --bg-surface [12]\./.test(line))).toBe(true)
  })
  it('the Compass sheet stands on the page\'s own ground, not on an always-dark one', () => {
    expect(css('components/voice/CompassActionsSheet.module.css')).not.toMatch(/--signature-/)
  })
})
