import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  MONITOR_ROW_H, MONITOR_ROW_H_WIDE, MONITOR_WIDE_QUERY, MONITOR_ROW_H_TOUCH, MONITOR_TOUCH_QUERY, monitorRowH,
} from '../Breadth'

// The virtualizer's fixed row height must equal the CSS row height at BOTH sizes,
// switched at the SAME breakpoint, or scroll-to-index drifts (owner 2026-11-19).
const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../Breadth.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

describe('Monitor row height follows the wide-screen breakpoint', () => {
  it('compact: .table --br-row-h equals MONITOR_ROW_H', () => {
    const base = /\.table\s*\{[^}]*--br-row-h:\s*(\d+)px/.exec(css)
    expect(Number(base?.[1])).toBe(MONITOR_ROW_H)
  })
  it('wide: the media block uses the same query and MONITOR_ROW_H_WIDE', () => {
    const at = css.indexOf(`@media ${MONITOR_WIDE_QUERY}`)
    expect(at, `no @media ${MONITOR_WIDE_QUERY} block`).toBeGreaterThan(-1)
    const block = /^@media[^{]*\{\s*\.table\s*\{([^}]*)\}/.exec(css.slice(at))
    expect(block, 'the wide block must set the .table variables').toBeTruthy()
    expect(Number(/--br-row-h:\s*(\d+)px/.exec(block[1])?.[1])).toBe(MONITOR_ROW_H_WIDE)
  })
  it('touch: the (max-width: 1024px) block sets MONITOR_ROW_H_TOUCH, a 44px finger target', () => {
    const at = css.indexOf(`@media ${MONITOR_TOUCH_QUERY}`)
    expect(at, `no @media ${MONITOR_TOUCH_QUERY} block`).toBeGreaterThan(-1)
    const block = /^@media[^{]*\{\s*\.table\s*\{([^}]*)\}/.exec(css.slice(at))
    expect(block, 'the first touch block must set the .table variables').toBeTruthy()
    expect(Number(/--br-row-h:\s*(\d+)px/.exec(block[1])?.[1])).toBe(MONITOR_ROW_H_TOUCH)
    expect(MONITOR_ROW_H_TOUCH).toBeGreaterThanOrEqual(44)
    expect(css.slice(at, at + 400)).toMatch(/\.thBtn\s*\{\s*min-height:\s*var\(--tap-min\)/)
  })
  it('the virtualizer picks touch first, then wide, else compact (desktop unchanged)', () => {
    const only = (q) => (x) => x === q
    expect(monitorRowH(only(MONITOR_TOUCH_QUERY))).toBe(MONITOR_ROW_H_TOUCH)
    expect(monitorRowH(only(MONITOR_WIDE_QUERY))).toBe(MONITOR_ROW_H_WIDE)
    expect(monitorRowH(() => false)).toBe(MONITOR_ROW_H)
  })
  it('body cells and headers take their height from --br-row-h', () => {
    expect(css).toMatch(/\.td\s*\{[^}]*height:\s*var\(--br-row-h\)/)
    expect(css).toMatch(/\.th\s*\{[^}]*height:\s*var\(--br-row-h\)/)
  })
})
