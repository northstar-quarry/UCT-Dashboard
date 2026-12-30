// Phone UX audit #15 (2026-12-29): on a phone the Today cards' names were cut off ("% above 50-d…", "% above 20-d…",
// "Advancers v…"): the name shared one line with the value, the change, the info dot and the universe chip. On a phone
// the name has its own line and the reading row sits under it (IntradayGrid.module.css).
//
// ⛔ Structural: jsdom applies no stylesheet, so this pins the rules and the markup they depend on. The drawn page is
// looked at in the pull request's WebKit screenshots (mobile-webkit-report, phone /breadth).
import fs from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import MetricMenu from './MetricMenu'
import { PANEL_BY_ID } from './intradayPanels'

const DIR = join(process.cwd(), 'src', 'pages', 'breadth', 'today')
const raw = fs.readFileSync(join(DIR, 'IntradayGrid.module.css'), 'utf8')
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
/** The bodies of every `@media (<query>) { … }` block of the file, joined. */
const blocks = (query) => [...css.matchAll(/@media ([^{]+)\{((?:[^{}]|\{[^{}]*\})*)\}/g)]
  .filter((m) => m[1].trim() === query).map((m) => m[2]).join(' ')
const phone = blocks('(max-width: 640px)')
const outsidePhone = css.replace(/@media \(max-width: 640px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g, ' ')

describe('Breadth Today card header on a phone: the name has its own line', () => {
  it('the title row wraps, and a full-width break sits between the name and the reading row', () => {
    expect(phone).toMatch(/\.titleRow \{[^}]*flex-wrap: wrap;/)
    // the break: a flex item as wide as the row and no height, ordered after the name and before everything else
    expect(phone).toMatch(/\.titleRow::after \{ content: ''; order: 1; flex: 0 0 100%; height: 0; \}/)
    expect(phone).toMatch(/\.titleRow > \.customTitle, \.titleRow > \.quietBtn \{ order: 0; \}/)
    expect(phone).toMatch(/\.titleRow > \* \{ order: 2; \}/)
  })

  it('the name may use the whole line before it is cut', () => {
    expect(phone).toMatch(/\.titleRow > \.quietBtn \{[^}]*max-width: 100%;/)
    // CONTROL: a name longer than the whole line still ends in an ellipsis instead of running off the card
    expect(css).toMatch(/\.quietLabel \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
  })

  it('the reading starts its own row: no divider before it, and the dot and the chip go to the far end', () => {
    const reading = /\.titleRow > \.reading \{([^}]*)\}/.exec(phone)?.[1] || ''
    expect(reading).toMatch(/margin-left: 0;/)
    expect(reading).toMatch(/padding-left: 0;/)
    expect(reading).toMatch(/border-left: 0;/)
    expect(reading).toMatch(/margin-right: auto;/)
  })

  it('the card grows by the line it gained, so the chart keeps its height', () => {
    const rows = [...phone.matchAll(/\.grid \{ grid-auto-rows: (\d+)px; \}/g)].map((m) => Number(m[1]))
    expect(rows).toEqual([260, 278])      // the earlier phone rule, then this one (the later rule wins)
  })

  it('CONTROL: tablet and desktop keep the one-line header', () => {
    expect(outsidePhone).toMatch(/\.titleRow \{ flex-wrap: nowrap; \}/)
    expect(outsidePhone).not.toMatch(/\.titleRow::after/)
    expect(outsidePhone).not.toMatch(/[^a-z-]order: \d/)      // ("border: 0" is not an order)
    expect(blocks('(max-width: 1024px)')).not.toMatch(/\.titleRow/)
  })
})

// The rules above select the name as a DIRECT child of the title row (`.titleRow > .quietBtn`). MetricMenu draws it.
describe('the markup the phone rules depend on', () => {
  beforeEach(() => { globalThis.fetch = vi.fn(async () => new Response('[]', { status: 200 })) })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('MetricMenu draws the name as one button with no wrapper around it, holding the whole name', () => {
    const def = PANEL_BY_ID.adv_dec
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <div data-row=""><MetricMenu value={def.id} onChange={() => {}} /></div>
      </SWRConfig>,
    )
    const row = container.querySelector('[data-row]')
    const name = screen.getByRole('button', { name: `Panel metric: ${def.label}` })
    expect(name.parentElement).toBe(row)
    expect(name.className).toMatch(/quietBtn/)
    expect(name.textContent).toBe(def.label)
  })

  it('IntradayPanel puts the name first in the title row, then the reading, the info dot and the universe chip', () => {
    const src = fs.readFileSync(join(DIR, 'IntradayPanel.jsx'), 'utf8')
    const start = src.indexOf('<div className={styles.titleRow}>')
    const row = src.slice(start, src.indexOf('<div className={styles.detailRow}>', start))
    expect(start).toBeGreaterThan(-1)
    const at = (needle) => row.indexOf(needle)
    const order = ['styles.customTitle', '<MetricMenu ', 'styles.reading', '<InfoDot ', 'styles.uniWrap'].map(at)
    expect(order.every((i) => i > -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })
})
