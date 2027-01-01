// Wave 10 Task 10.15: the seven ready-made ("dedicated") widget embeds, drawn from REAL payloads of be's own builders
// (shelf_discipline.py, shelf_compose.py, run against a seeded scratch sqlite: __fixtures__/dedicatedPayloads.json).
// Every assertion reads RENDERED TEXT or the drawn SVG, never component state.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import FIX from './__fixtures__/dedicatedPayloads.json'
import TiltCheckEmbed from './TiltCheckEmbed'
import RevengeCleanEmbed from './RevengeCleanEmbed'
import PlanVsActualEmbed from './PlanVsActualEmbed'
import RiskLeftTodayEmbed from './RiskLeftTodayEmbed'
import PropFirmEmbed from './PropFirmEmbed'
import GamePlanEmbed from './GamePlanEmbed'
import AlertsFiredEmbed from './AlertsFiredEmbed'
import { CARD_MENU } from '../CardMenu'
import { DAY_LABELS } from './RevengeCleanEmbed'
import { NOT_SET } from './PlanVsActualEmbed'
import { normalizeParams } from '../../../../../widgets/registry'
import { fmtDay } from './SnapshotFrame'
import * as SNAPSHOT_EMBEDS from './snapshotEmbeds'
import { menuRow, pressRow, queryRow } from '../../../lib/testing/card.testkit'

const EMBEDS = {
  myTiltCheck: TiltCheckEmbed,
  myRevengeClean: RevengeCleanEmbed,
  myPlanVsActual: PlanVsActualEmbed,
  myRiskLeftToday: RiskLeftTodayEmbed,
  myPropFirm: PropFirmEmbed,
  myGamePlan: GamePlanEmbed,
  myAlertsFired: AlertsFiredEmbed,
}
/** The brand-new member's fixture for each kind (be's own `u-new` member: no trades, accounts, fires or limits). */
const BRAND_NEW = {
  myTiltCheck: 'tilt_new', myRevengeClean: 'revenge_new', myPlanVsActual: 'pva_new', myRiskLeftToday: 'risk_new',
  myPropFirm: 'prop_new', myGamePlan: 'game_new', myAlertsFired: 'alerts_new',
}
const FORBIDDEN = ['$0', '0%', '0 of', '(0)']
/** A cell, item or label whose whole text is a bare 0 (review M-2): the global no-zero constraint's other half. */
const bareZeros = (container) => [...container.querySelectorAll('td, th, li, p, span')]
  .filter((n) => n.children.length === 0 && /^\s*0\s*$/.test(n.textContent))

const CSS_TEXT = readFileSync(
  join(process.cwd(), 'src/pages/journal-2-0/components/notebook/widgets/DedicatedEmbeds.module.css'), 'utf8')
const fixturesOf = (kind) => Object.entries(FIX).filter(([, f]) => f.kind === kind)
const attrsOf = (name) => ({ widgetId: FIX[name].kind, params: FIX[name].payload })
const draw = (name, props = {}) => {
  const Embed = EMBEDS[FIX[name].kind]
  return render(<Embed attrs={attrsOf(name)} {...props} />)
}

/** Every sentence the payload carries for a member to read, in any of its line lists. */
function sentencesOf(p) {
  const out = []
  const take = (xs) => { if (Array.isArray(xs)) for (const x of xs) if (typeof x === 'string' && x) out.push(x) }
  take(p.lines); take(p.notices); take(p.notes)
  for (const b of Array.isArray(p.accounts) ? p.accounts : []) take(b?.lines)
  for (const k of ['wire', 'reporting', 'risk']) take(p[k]?.lines)
  for (const r of Array.isArray(p.rows) ? p.rows : []) if (typeof r?.text === 'string') out.push(r.text)
  return out
}
/** Everything the widget renders, header included. */
const bodyText = (container) => container.textContent || ''

let fetchSpy
beforeEach(() => {
  fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => vi.unstubAllGlobals())

describe('the fixtures are real builder payloads for every kind and state', () => {
  it('covers each kind, its brand-new member, and the states the brief names', () => {
    for (const kind of Object.keys(EMBEDS)) expect(fixturesOf(kind).length, kind).toBeGreaterThan(2)
    for (const name of Object.values(BRAND_NEW)) expect(FIX[name], name).toBeTruthy()
    for (const name of ['risk_past', 'prop_past', 'game_wire_gap', 'game_reporting_gap', 'alerts_one_log_gap',
      'revenge_capped', 'alerts_capped', 'game_capped', 'risk_capped', 'tilt_capped', 'pva_no_stop',
      'revenge_mixed', 'tilt_zero', 'risk_no_size', 'risk_mixed', 'risk_unread', 'prop_excluded', 'game_risk_gap',
      'alerts_both_gap']) {
      expect(FIX[name], name).toBeTruthy()
    }
  })
})

describe.each(Object.keys(EMBEDS))('%s', (kind) => {
  it('renders_payload_sentences_verbatim', () => {
    for (const [name, f] of fixturesOf(kind)) {
      const { container, unmount } = draw(name)
      const said = sentencesOf(f.payload)
      expect(said.length, name).toBeGreaterThan(0)
      // A row of a table carries its name once: "Stop" heads the row, and the sentence beside it goes on from there.
      const texts = [...container.querySelectorAll('li, p, td')].map((n) => {
        const name = n.tagName === 'TD' && n === n.parentElement.lastElementChild && n.parentElement.querySelector('th')
        return name ? `${name.textContent}: ${n.textContent}` : n.textContent
      })
      for (const line of said) expect(texts, `${name}: ${line}`).toContain(line)
      expect(fetchSpy, 'a snapshot never fetches on mount').not.toHaveBeenCalled()
      unmount()
    }
  })

  it('brand_new_member_no_zero_strings', () => {
    const name = BRAND_NEW[kind]
    const { container } = draw(name)
    const text = bodyText(container)
    expect(text.length).toBeGreaterThan(0)
    for (const bad of FORBIDDEN) expect(text, `${name} shows ${bad}`).not.toContain(bad)
    expect(bareZeros(container).map((n) => n.outerHTML), name).toEqual([])
    // ...and in table form too, where a chart offers one.
    if (screen.queryByRole('button', { name: CARD_MENU }) && queryRow('Show as table')) {
      pressRow('Show as table')
      for (const bad of FORBIDDEN) expect(bodyText(container), `${name} table shows ${bad}`).not.toContain(bad)
      expect(bareZeros(container).map((n) => n.outerHTML), `${name} table`).toEqual([])
    }
  })

  it('the keys the embed reads survive the registry (normalizeParams), so a real refresh draws the same widget', () => {
    const scrub = (html) => html.replace(/_r_\w+_|:r\w+:|«r\w+»/g, '')
    for (const [name, f] of fixturesOf(kind)) {
      const kept = normalizeParams(kind, f.payload)
      // a null is an absent value to every embed; anything else the payload carries must be kept
      const lost = Object.keys(f.payload).filter((k) => f.payload[k] !== null && !(k in kept))
      expect(lost, `${name} loses ${lost}`).toEqual([])
      const Embed = EMBEDS[kind]
      const raw = render(<Embed attrs={{ widgetId: kind, params: f.payload }} />)
      const rawHtml = scrub(raw.container.innerHTML)
      raw.unmount()
      const norm = render(<Embed attrs={{ widgetId: kind, params: kept }} />)
      expect(scrub(norm.container.innerHTML), name).toBe(rawHtml)
      norm.unmount()
    }
  })
})

describe('bars', () => {
  it('past_limit_hatched_and_labelled', () => {
    for (const name of ['risk_past', 'prop_past']) {
      const { container, unmount } = draw(name)
      const past = [...container.querySelectorAll('[data-past]')]
      expect(past.length, name).toBeGreaterThan(0)
      for (const row of past) {
        // HATCHED: the past-the-limit segment is filled with a pattern, never a flat colour.
        const seg = row.querySelector('[data-bar-past]')
        expect(seg, name).not.toBeNull()
        const ref = /^url\(#(.+)\)$/.exec(seg.getAttribute('fill'))
        expect(ref, name).not.toBeNull()
        const pattern = row.querySelector(`pattern[id="${CSS.escape(ref[1])}"]`)
        expect(pattern, name).not.toBeNull()
        // ...and the pattern DRAWS: a stroked hatch line, whose class carries a stroke (review M-6).
        const stroke = pattern.querySelector('line[data-hatch-line], path[data-hatch-line]')
        expect(stroke, name).not.toBeNull()
        expect(stroke.getAttribute('class')).toMatch(/hatchLine/)
        expect(/\.hatchLine\s*\{[^}]*stroke:\s*var\(--set-orange\)[^}]*stroke-width:\s*[1-9]/.test(CSS_TEXT), name).toBe(true)
        // ...and the limit is marked.
        expect(row.querySelector('[data-limit-mark]'), name).not.toBeNull()
        // LABELLED: the legend says it in words.
        expect(within(row).getByText('Past the limit')).toBeInTheDocument()
      }
      unmount()
    }
    // CONTROL: a bar inside its limit is neither hatched nor labelled past it.
    const { container } = draw('risk_normal')
    const bar = container.querySelector('[data-testid="risk-bar"]')
    expect(bar).not.toBeNull()
    expect(bar.hasAttribute('data-past')).toBe(false)
    expect(bar.querySelector('[data-bar-past]')).toBeNull()
    expect(within(bar).queryByText('Past the limit')).toBeNull()
    expect(bar.querySelector('[data-bar-left]')).not.toBeNull()
  })

  it('every bar is one slim line, inline SVG, drawn at the height its box has', () => {
    const boxed = /\.bar\s*\{[^}]*\bheight:\s*(\d+)px/.exec(CSS_TEXT)[1]
    for (const name of ['risk_normal', 'risk_past', 'prop_normal', 'prop_past', 'tilt_normal', 'tilt_big']) {
      const { container, unmount } = draw(name)
      const bars = [...container.querySelectorAll('svg[data-bar]')]
      expect(bars.length, name).toBeGreaterThan(0)
      for (const svg of bars) {
        expect(svg.getAttribute('height'), name).toBe(boxed)
        expect(svg.getAttribute('viewBox').split(' ')[3], name).toBe(boxed)
      }
      unmount()
    }
  })

  it('a bar is drawn from the carried figures: the used share of the limit', () => {
    const { container } = draw('risk_normal')        // used $200 of a $500 limit
    const used = container.querySelector('[data-bar-used]')
    expect(Number(used.getAttribute('width'))).toBeCloseTo((200 / 500) * 300, 5)
  })

  it('Tilt check draws two bars, each with its own win rate beside its name, and says a small sample in words', () => {
    const { container } = draw('tilt_normal')
    const p = FIX.tilt_normal.payload
    expect(container.querySelectorAll('[data-bar-rate]')).toHaveLength(2)
    const rate = (g) => `${Math.round(g.winRate * 100)}% win rate`
    expect(screen.getByTestId('tilt-bar-After a loss').textContent).toContain(rate(p.after))
    expect(screen.getByTestId('tilt-bar-Other trades').textContent).toContain(rate(p.other))
    expect(screen.getAllByText('small sample')).toHaveLength(2)
    expect(Number(container.querySelectorAll('[data-bar-rate]')[0].getAttribute('width'))).toBeCloseTo(p.after.winRate * 300, 5)
  })

  it('a group too small for a win rate draws no bar and no number', () => {
    const { container } = draw('tilt_capped')        // "Not enough trades yet (2)" / (1)
    expect(container.querySelector('svg[data-bar]')).toBeNull()
    expect(screen.queryByRole('button', { name: CARD_MENU })).toBeNull()   // "Show as table" would be its only row
  })
})

describe('revenge cells (W10-R54: a dated strip from `days` only)', () => {
  const REVENGE = ['revenge_normal', 'revenge_every_day', 'revenge_dates_only', 'revenge_not_read', 'revenge_new',
    'revenge_mixed', 'revenge_capped', 'revenge_every_day_dates_only']
  const cellsOf = () => within(screen.getByTestId('revenge-cells')).getAllByRole('listitem')

  it('revenge_cells_have_text_labels', () => {
    for (const name of REVENGE) {
      const p = FIX[name].payload
      const { unmount } = draw(name)
      const cells = cellsOf()
      expect(cells, name).toHaveLength(p.window)
      cells.forEach((c, i) => {
        // cell i is the payload's day i (oldest first), labelled with its day AND its state, as text
        expect(c.textContent, `${name} #${i}`).toBe(`${fmtDay(p.days[i].day)}: ${DAY_LABELS[p.days[i].state]}`)
        expect(c.getAttribute('title'), 'one label only').toBeNull()
      })
      unmount()
    }
  })

  it('a brand-new member draws 30 "No trades" days and no "Clean" anywhere', () => {
    const { container } = draw('revenge_new')
    const cells = cellsOf()
    expect(cells).toHaveLength(30)
    for (const c of cells) expect(c.textContent).toMatch(/: No trades$/)
    expect(container.textContent).not.toMatch(/Clean/)
    pressRow('Show as table')
    expect(container.textContent).not.toMatch(/Clean/)
    expect(within(screen.getByRole('table', { name: 'Revenge trades by day, as a table' })).getAllByText('No trades'))
      .toHaveLength(30)
  })

  it('the mixed book draws all four states, oldest first, with both ends dated', () => {
    const p = FIX.revenge_mixed.payload
    const { container } = draw('revenge_mixed')
    expect(new Set(p.days.map((x) => x.state))).toEqual(new Set(Object.keys(DAY_LABELS)))
    const states = [...container.querySelectorAll('[data-cell]')].map((n) => n.getAttribute('data-cell'))
    expect(states).toEqual(p.days.map((x) => x.state))
    expect(screen.getByTestId('revenge-ends').textContent)
      .toBe(`${fmtDay(p.days[0].day)}${fmtDay(p.days[p.days.length - 1].day)}`)
    for (const t of Object.values(DAY_LABELS)) {
      expect(screen.getAllByText(t).some((n) => n.closest('[data-testid="revenge-cells"]') === null), t).toBe(true)
    }
  })

  it('the strip is drawn from `days`, never from the counts', () => {
    const p = FIX.revenge_mixed.payload
    const lying = { ...p, clean: 30, checked: 30, noTrades: 0, notChecked: 0 }
    const { container } = render(<RevengeCleanEmbed attrs={{ widgetId: 'myRevengeClean', params: lying }} />)
    expect([...container.querySelectorAll('[data-cell]')].map((n) => n.getAttribute('data-cell')))
      .toEqual(p.days.map((x) => x.state))
  })

  it('a missing, short or unknown-state `days` draws no strip but keeps its sentences', () => {
    const p = FIX.revenge_mixed.payload
    const bad = [
      { ...p, days: undefined },
      { ...p, days: p.days.slice(1) },
      { ...p, days: [...p.days.slice(1), { day: '2026-10-23', state: 'weird' }] },
      { ...p, days: [...p.days.slice(1), { state: 'clean' }] },
    ]
    for (const params of bad) {
      const { container, unmount } = render(<RevengeCleanEmbed attrs={{ widgetId: 'myRevengeClean', params }} />)
      expect(container.querySelector('[data-testid="revenge-cells"]')).toBeNull()
      expect(screen.queryByRole('button', { name: CARD_MENU })).toBeNull()
      expect(screen.getByText(p.lines[0])).toBeInTheDocument()
      unmount()
    }
  })

  it('each state is told apart without colour: hatch, a bare outline, dashed, a mark', () => {
    // every rule that names the class, so a cell and its swatch in the legend can share one (review N-4)
    const rules = (sel) => [...CSS_TEXT.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join(' ')
    for (const at of ['cell', 'sw']) {
      expect(rules(`.${at}Flagged`), at).toMatch(/repeating-linear-gradient/)
      expect(rules(`.${at}NotChecked`), at).toMatch(/1px dashed/)
      expect(rules(`.${at}NoTrades`), at).toMatch(/box-shadow:\s*inset 0 0 0 1px/)
      expect(rules(`.${at}NoTrades`), at).not.toMatch(/background|dashed/)
      expect(rules(`.${at}NoTrades::after`), at).toBe('')
      expect(rules(`.${at}Clean::after`), at).toMatch(/content:\s*''[^]*background:\s*var\(--set-text\)/)
    }
    const { container } = draw('revenge_mixed')
    expect(container.querySelector('[data-cell="no_trades"]').className).toMatch(/cellNoTrades/)
    expect(container.querySelector('[data-cell="flagged"]').className).toMatch(/cellFlagged/)
  })
})

describe('Show as table', () => {
  const CHARTS = [
    ['tilt_normal', 'Tilt check, as a table'],
    ['revenge_normal', 'Revenge trades by day, as a table'],
    ['risk_normal', 'Risk left today, as a table'],
    ['prop_normal', 'Prop-firm rules, as a table'],
  ]
  it('show_as_table_toggle_per_chart', () => {
    for (const [name, tableName] of CHARTS) {
      const { container, unmount } = draw(name)
      const ticked = () => menuRow('Show as table').getAttribute('aria-checked')
      expect(ticked(), name).toBe('false')
      expect(screen.queryByRole('table', { name: tableName }), name).toBeNull()
      pressRow('Show as table')
      expect(ticked(), name).toBe('true')
      expect(screen.getByRole('table', { name: tableName }), name).toBeInTheDocument()
      expect(container.querySelector('[data-bar-used], [data-bar-rate], [data-testid="revenge-cells"]'), name).toBeNull()
      pressRow('Show as table')
      expect(screen.queryByRole('table', { name: tableName }), name).toBeNull()
      unmount()
    }
  })

  it('the tables carry the payload figures through the phase 1 formatters', () => {
    draw('risk_past')
    pressRow('Show as table')
    const row = screen.getByRole('row', { name: /Main/ })
    expect(row.textContent).toContain('$500.00')
    expect(row.textContent).toContain('$600.00')
    expect(row.textContent).toContain('-$100.00')
    expect(row.textContent).toContain('$250.00')
    expect(row.textContent).toContain('-$350.00')
  })

  it('a carried zero reads "none" in a table, never $0.00', () => {
    draw('risk_none_used')
    pressRow('Show as table')
    const row = screen.getByRole('row', { name: /Main/ })
    expect(row.textContent).not.toContain('$0')
    expect(within(row).getAllByText('none').length).toBeGreaterThan(0)
  })

  it('the revenge table is one row per day, then each flagged day with its symbol', () => {
    const p = FIX.revenge_normal.payload
    draw('revenge_normal')
    pressRow('Show as table')
    const byDay = screen.getByRole('table', { name: 'Revenge trades by day, as a table' })
    const rows = within(byDay).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(30)
    rows.forEach((r, i) => expect(r.textContent).toBe(`${fmtDay(p.days[i].day)}${DAY_LABELS[p.days[i].state]}`))
    const table = screen.getByRole('table', { name: 'Revenge re-entries' })
    expect(within(table).getAllByRole('row')).toHaveLength(1 + p.flagged.length)
    expect(within(table).getAllByText('20m').length).toBe(p.flagged.length)   // the shared duration formatter
  })

  it('a capped re-entries list says, in the server words, how many it left out', () => {
    const p = FIX.revenge_capped.payload
    expect(p.truncated).toBeGreaterThan(0)
    const line = p.lines[p.lines.length - 1]
    expect(line).toMatch(/not shown\.$/)
    draw('revenge_capped')
    expect(screen.getByText(line)).toBeInTheDocument()
    pressRow('Show as table')
    expect(within(screen.getByRole('table', { name: 'Revenge re-entries' })).getAllByRole('row'))
      .toHaveLength(1 + p.flagged.length)
    expect(screen.getByText(line)).toBeInTheDocument()
  })

  it('a same-minute re-entry never reads 0 min', () => {
    const p = { ...FIX.revenge_normal.payload, flagged: [{ day: '2026-10-07', symbol: 'NVDA', minutesApart: 0 }] }
    const { container } = render(<RevengeCleanEmbed attrs={{ widgetId: 'myRevengeClean', params: p }} />)
    pressRow('Show as table')
    const table = screen.getByRole('table', { name: 'Revenge re-entries' })
    expect(table.textContent).toContain('<1m')
    expect(container.textContent).not.toMatch(/\b0 ?min|\b0m\b/)
  })

  it('the risk table keeps each account heading over its own sentences', () => {
    draw('risk_capped')
    pressRow('Show as table')
    for (const b of FIX.risk_capped.payload.accounts) {
      const head = screen.getAllByRole('heading', { name: b.name }).find((h) => h.closest('[data-testid="risk-block"]'))
      const block = head.closest('[data-testid="risk-block"]')
      expect([...block.querySelectorAll('li')].map((li) => li.textContent)).toEqual(b.lines)      // an amount stands in its own element (privacy)
    }
  })

  it('the tilt table hides what the server hides, and a rate of 0 reads "no wins"', () => {
    const p = { ...FIX.tilt_normal.payload, other: { n: 3, winRate: null, avg: null, net: -70, sample: 'hide',
      text: 'Not enough trades yet (3)' } }
    const { unmount } = render(<TiltCheckEmbed attrs={{ widgetId: 'myTiltCheck', params: p }} />)
    pressRow('Show as table')
    const row = screen.getByRole('row', { name: /Other trades/ })
    expect(row.textContent).toBe('Other tradesNot enough trades yet (3)')
    expect(row.textContent).not.toContain('70')
    unmount()
    const { container } = draw('tilt_zero')
    expect(container.textContent).not.toMatch(/(^|[^\d.])0%/)
    const after = screen.getByTestId('tilt-bar-After a loss')
    expect(after.textContent).toContain('no wins')
    expect(after.querySelector('svg[data-bar]')).not.toBeNull()
    expect(after.querySelector('[data-bar-rate]')).toBeNull()
    pressRow('Show as table')
    expect(screen.getByRole('row', { name: /After a loss/ }).textContent).toContain('no wins')
    expect(container.textContent).not.toMatch(/(^|[^\d.])0%/)
  })

  it('"about even" is decided in whole dollars, as the server decides it', () => {
    const p = { ...FIX.tilt_normal.payload, other: { ...FIX.tilt_normal.payload.other, avg: 0.3 } }
    render(<TiltCheckEmbed attrs={{ widgetId: 'myTiltCheck', params: p }} />)
    pressRow('Show as table')
    const row = screen.getByRole('row', { name: /Other trades/ })
    expect(row.textContent).toContain('about even')
    expect(row.textContent).not.toContain('$0.30')
  })
})

describe('Plan vs actual', () => {
  it('plan_vs_actual_no_stop_set_row', () => {
    const { container } = draw('pva_no_stop')
    const stop = container.querySelector('tr[data-row="Stop"]')
    expect(stop).not.toBeNull()
    expect(stop.textContent).toContain('No stop set')
    expect(stop.textContent).toContain('$96.00')            // the plan's stop
    expect(stop.textContent).not.toContain('$100.00')       // never the placeholder (entry-priced) stop
    expect(stop.textContent).not.toMatch(/\$0/)
    // the Actual cell says, in visible words, that there is no stop; it never shows the planned figure
    const actual = stop.querySelector('td[data-col="actual"]')
    expect(actual.textContent).toBe(NOT_SET)
    expect(actual.querySelector('[aria-label]')).toBeNull()
  })

  it('the rows are a table of the four rows, planned against actual', () => {
    draw('pva_normal')
    const table = screen.getByTestId('pva-table')
    const labels = within(table).getAllByRole('rowheader').map((n) => n.textContent)
    expect(labels).toEqual(['Entry', 'Stop', 'Target', 'R'])
    expect(table.querySelector('tr[data-row="Entry"]').textContent).toContain('$100.50')
    expect(table.querySelector('tr[data-row="R"]').textContent).toContain('+1.5R')
  })

  it('an unlinked or unavailable trade says its sentence and draws no table', () => {
    for (const name of ['pva_unlinked', 'pva_new']) {
      const { unmount } = draw(name)
      expect(screen.queryByTestId('pva-table')).toBeNull()
      expect(screen.getByText(FIX[name].payload.lines[0])).toBeInTheDocument()
      unmount()
    }
  })
})

describe('Pre-market game plan', () => {
  it('game_plan_part_gap_alone', () => {
    for (const [name, gap] of [['game_wire_gap', 'wire'], ['game_reporting_gap', 'reporting']]) {
      const p = FIX[name].payload
      const { container, unmount } = draw(name)
      for (const key of ['wire', 'reporting', 'risk']) {
        const part = container.querySelector(`section[data-part="${key}"]`)
        expect(part, `${name}: ${key}`).not.toBeNull()
        expect([...part.querySelectorAll('li')].map((n) => n.textContent), `${name}: ${key}`).toEqual(p[key].lines)
      }
      // The gap is said in its own part only; the others still carry their own sentences.
      const gapLine = p[gap].lines[0]
      expect(container.querySelector(`section[data-part="${gap}"]`).textContent).toContain(gapLine)
      for (const key of ['wire', 'reporting', 'risk'].filter((k) => k !== gap)) {
        expect(container.querySelector(`section[data-part="${key}"]`).textContent, key).not.toContain(gapLine)
      }
      unmount()
    }
  })

  it('a capped list of names shows the server line for the rest', () => {
    draw('game_capped')
    expect(screen.getByText('2 more names report today.')).toBeInTheDocument()
  })
})

describe('Alerts that fired', () => {
  it('rows are the payload rows, newest first, with the log\'s own words', () => {
    draw('alerts_capped')
    const rows = within(screen.getByTestId('alerts-rows')).getAllByRole('listitem')
    expect(rows).toHaveLength(FIX.alerts_capped.payload.rows.length)
    expect(rows[0].textContent).toContain(FIX.alerts_capped.payload.rows[0].what)
    expect(rows[0].textContent).toContain(FIX.alerts_capped.payload.rows[0].symbol)
  })

  it('one log unreadable still shows the other log\'s fire and says so', () => {
    draw('alerts_one_log_gap')
    expect(screen.getByText("Some alerts couldn't be read right now.")).toBeInTheDocument()
    expect(within(screen.getByTestId('alerts-rows')).getAllByRole('listitem')).toHaveLength(1)
  })
})

describe('lazy chunk', () => {
  it('snapshotEmbeds.js carries one row per dedicated kind', () => {
    for (const [kind, Embed] of Object.entries(EMBEDS)) expect(SNAPSHOT_EMBEDS[kind], kind).toBe(Embed)
  })
})

describe('R-31: nothing overflows a 390 px phone', () => {
  const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/widgets/DedicatedEmbeds.module.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  it('no rule forbids wrapping or sets a width wider than a phone column', () => {
    // Two may not wrap: the visually-hidden label (one pixel, read only by a screen reader), and an amount with its
    // minus sign ("−$1,240.50" is one word, and shorter than any column).
    expect(css.replace(/\.(srOnly|whole)\s*\{[^}]*\}/g, '')).not.toMatch(/white-space:\s*nowrap/)
    for (const m of css.matchAll(/(?:^|[;{\s])(?:min-)?width:\s*(\d+)px/g)) expect(Number(m[1])).toBeLessThan(100)
  })
  it('every block of text wraps anywhere, and the revenge grid shares its width', () => {
    for (const cls of ['lines', 'heading', 'barLabel', 'alert']) {
      expect(new RegExp(`\\.${cls}\\s*\\{[^}]*overflow-wrap:\\s*anywhere`).test(css), cls).toBe(true)
    }
    expect(/\.cells\s*\{[^}]*repeat\(10, minmax\(0, 1fr\)\)/.test(css)).toBe(true)
  })
})

describe('the paths round 1 added fixtures for', () => {
  it('Risk left today with no own size: the sentence, no bar, no table to ask for', () => {
    const { container } = draw('risk_no_size')
    expect(screen.getAllByText('Set your account size to turn your daily loss limit into dollars.').length).toBeGreaterThan(0)
    expect(container.querySelector('svg[data-bar]')).toBeNull()
    expect(screen.queryByRole('button', { name: CARD_MENU })).toBeNull()
    for (const bad of FORBIDDEN) expect(container.textContent).not.toContain(bad)
  })

  it('a sized and an unsized account: one bar, its table, and "no data" for the unsized limit', () => {
    const { container } = draw('risk_mixed')
    expect(container.querySelectorAll('svg[data-bar]')).toHaveLength(1)
    pressRow('Show as table')
    const row = screen.getByRole('row', { name: /^Unsized/ })
    expect(within(row).getAllByText('no data').length).toBeGreaterThanOrEqual(3)
  })

  it('prop-firm footnotes and the excluded-trades sentence render', () => {
    const p = FIX.prop_excluded.payload
    expect(p.notes.length).toBeGreaterThan(0)
    draw('prop_excluded')
    for (const n of p.notes) expect(within(screen.getByTestId('prop-notes')).getByText(n)).toBeInTheDocument()
    expect(screen.getByText('Includes 1 trade you excluded from analytics.')).toBeInTheDocument()
  })

  it('a game plan whose risk part could not be read keeps the wire and the names', () => {
    const p = FIX.game_risk_gap.payload
    const { container } = draw('game_risk_gap')
    expect(container.querySelector('section[data-part="risk"]').textContent).toContain(p.risk.lines[0])
    expect(container.querySelector('section[data-part="wire"]').textContent).toContain(p.wire.lines[0])
    expect(container.querySelector('section[data-part="reporting"]').textContent).toContain(p.reporting.lines[0])
  })

  it('both alert logs unreadable: the one sentence, no rows, never "No alerts fired"', () => {
    const { container } = draw('alerts_both_gap')
    expect(screen.getByText("Some alerts couldn't be read right now.")).toBeInTheDocument()
    expect(screen.queryByTestId('alerts-rows')).toBeNull()
    expect(container.textContent).not.toContain('No alerts fired')
  })
})
