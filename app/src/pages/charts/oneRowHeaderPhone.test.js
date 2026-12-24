// ⛔ THE ONE-ROW CHART HEADER STAYS ONE ROW ON A PHONE. It has a fixed height and drops what does not fit, and it learns
// that something does not fit from the row being CLIPPED (ChartPane's useRowLadder). The older phone rule let the row wrap,
// so it never clipped and never dropped anything: the timeframes, the session switch and the settings gear stood on lines
// two and three, behind the chart. On the Journal's trade and position pages a phone could press none of the nine
// (2026-12-24). jsdom does no layout, so this does the cascade's arithmetic on the stylesheet.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const CSS = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/pages/charts/ChartsWorkspace.module.css'), 'utf8')

/** The declarations that win at phone width for an element with `classes`, inside an ancestor with `within`. */
export function phoneStyle(css, classes, within = []) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks = []
  let depth = 0; let start = 0; let head = ''; let media = null
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      const h = text.slice(start, i).trim()
      if (depth === 0 && h.startsWith('@')) media = h
      else head = h
      depth++; start = i + 1
    } else if (text[i] === '}') {
      if (head) { blocks.push([media, head, text.slice(start, i)]); head = '' }
      depth--; start = i + 1
      if (depth === 0) media = null
    } else if (text[i] === ';' && depth === 0) start = i + 1
  }
  const has = (part, set) => /^(\.[\w-]+)+$/.test(part) && part.slice(1).split('.').every((c) => set.includes(c))
  const won = {}
  blocks.forEach(([m, sel, body]) => {
    if (m && m !== '@media (max-width: 640px)' && m !== '@media (max-width: 1024px)') return
    for (const s of sel.split(',').map((x) => x.trim())) {
      const parts = s.split(/\s+/)
      if (!has(parts.at(-1), classes) || parts.length > 2 || (parts.length === 2 && !has(parts[0], within))) continue
      const weight = (s.match(/\./g) || []).length
      for (const [, k, v] of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) if (!won[k] || weight >= won[k].weight) won[k] = { weight, v: v.trim() }
    }
  })
  return Object.fromEntries(Object.entries(won).map(([k, x]) => [k, x.v]))
}

it('the date box in the header is sized from its touch text, so the year is whole', () => {
  const css = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/pages/charts/widgets/ChartDateNav.module.css'), 'utf8')
  expect(phoneStyle(css, ['field']).width).toBe('calc(6.8em + 14px)')
})

describe('the one-row chart header at phone width', () => {
  it('does not wrap, and clips, so it drops what does not fit', () => {
    const s = phoneStyle(CSS, ['chartHeaderTop', 'chartHeaderTopOneRow'])
    expect([s['flex-wrap'], s.overflow]).toEqual(['nowrap', 'hidden'])
  })

  it('keeps its right end on the row', () => {
    const s = phoneStyle(CSS, ['headerTopRight'], ['chartHeaderTop', 'chartHeaderTopOneRow'])
    expect([s.width, s['flex-wrap'], s['margin-left']]).toEqual(['auto', 'nowrap', 'auto'])
  })

  it('NON-VACUITY: the header without timeframes still wraps, so the check reads the phone rules', () => {
    const s = phoneStyle(CSS, ['chartHeaderTop'])
    expect([s['flex-wrap'], s.overflow]).toEqual(['wrap', 'visible'])
    expect(phoneStyle(CSS, ['headerTopRight'], ['chartHeaderTop']).width).toBe('100%')
  })
})
