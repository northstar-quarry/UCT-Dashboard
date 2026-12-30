// @vitest-environment node
// Finish program, lane FE2, finding P5 — finger targets that were tall enough but too NARROW.
//
// A browser walk at 820 and 390 px measured the chart block's buttons at 34 to 43 px wide, the Reporting soon symbol
// link at 41 and the template picker's "All" chip at 37. Each already had the 44 px HEIGHT; none declared a width. This
// reads the declarations (jsdom lays nothing out; the browser walk measures the boxes): at 1024 px and below each of
// those classes declares BOTH floors.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f) => readFileSync(resolve(HERE, f), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

/** The bodies of every `@media` block in `css` whose condition matches `re`, joined. */
function media(css, re) {
  const out = []
  const open = /@media([^{]+)\{/g
  let m
  while ((m = open.exec(css))) {
    let depth = 1
    let i = open.lastIndex
    while (i < css.length && depth) { if (css[i] === '{') depth += 1; else if (css[i] === '}') depth -= 1; i += 1 }
    if (re.test(m[1])) out.push(css.slice(open.lastIndex, i - 1))
  }
  return out.join('\n')
}
/** Every declaration block in `css` whose selector list names `.cls` (as a whole class). */
function rules(css, cls) {
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(css))) if (new RegExp(`\\.${cls}(?![\\w-])`).test(m[1])) out.push(m[2])
  return out.join(';')
}
const TOUCH = /max-width:\s*1024px/
const FLOOR = /var\(--tap-min(, 44px)?\)/
const floorOf = (css, cls, prop) => new RegExp(`${prop}:\\s*var\\(--tap-min(, 44px)?\\)`).test(rules(media(css, TOUCH), cls))

describe('P5 — 44 px wide as well as tall, at 1024 px and below', () => {
  const embed = read('WidgetEmbedView.module.css')
  const page = read('page.module.css')
  const parts = read('library/parts.module.css')

  it('the chart block: every button of its row; the timeframe is the app\'s own choice button, pressed as 44 px', () => {
    expect(floorOf(embed, 'toolBtn', 'min-width'), 'toolBtn min-width').toBe(true)
    expect(floorOf(embed, 'toolBtn', 'min-height'), 'toolBtn min-height').toBe(true)
    expect(read('WidgetEmbedView.jsx')).toMatch(/<ChoiceMenu ariaLabel="Timeframe"/)
    const pick = read('../../../../components/chart/ChoiceMenu.module.css')
    expect(rules(pick, 'btn')).toMatch(/height:\s*28px/)
    expect(rules(media(pick, TOUCH), 'btn')).toMatch(/inset:\s*-8px 0/)   // 8 + 28 + 8
  })

  it('no narrower floor is left behind for touch (the old 34 px one)', () => {
    expect(media(embed, /hover:\s*none/)).not.toMatch(/min-width:\s*\d+px/)
    expect(FLOOR.test('var(--tap-min, 44px)')).toBe(true)
  })

  it('the row stands above the plot, a finger high, and never runs off it: where it is too narrow its tools are rows of the "…"', () => {
    const row = rules(embed, 'headRow')
    expect(row).toMatch(/position:\s*static/)
    expect(row).toMatch(/min-height:\s*44px/)
    const view = read('WidgetEmbedView.jsx')
    expect(Number(/const TOOLS_MIN_W = (\d+)/.exec(view)?.[1])).toBeGreaterThanOrEqual(340)
    expect(view).toMatch(/const folded = phoneMode \|\| \(headRow && wrapWidth > 0 && wrapWidth < TOOLS_MIN_W\)/)
  })

  it('Reporting soon: the symbol link (48 px at every width) and the row actions, both from the shared parts', () => {
    expect(Number(/min-width:\s*(\d+)px/.exec(rules(page, 'symbol'))?.[1])).toBeGreaterThanOrEqual(44)
    expect(floorOf(page, 'symbol', 'min-height'), 'symbol min-height').toBe(true)
    for (const prop of ['min-width', 'min-height']) expect(floorOf(parts, 'btn', prop), `btn ${prop}`).toBe(true)
    const soon = read('ReportingSoon.jsx')
    expect(soon).toMatch(/import s from '\.\/page\.module\.css'/)
    expect(soon).toMatch(/className=\{s\.symbol\}/)
    const buttons = soon.match(/<button\b[^>]*>/g)
    expect(buttons.length).toBeGreaterThan(0)
    for (const b of buttons) expect(b).toMatch(/p\.btn/)
  })

  it('CONTROL — the reader tells a declared floor from a missing one', () => {
    const css = '@media (max-width: 1024px) { .a { min-width: var(--tap-min, 44px); } .b { color: red; } }'
    expect(floorOf(css, 'a', 'min-width')).toBe(true)
    expect(floorOf(css, 'b', 'min-width')).toBe(false)
    expect(floorOf('.a { min-width: var(--tap-min, 44px); }', 'a', 'min-width')).toBe(false)   // not inside the touch block
  })
})
