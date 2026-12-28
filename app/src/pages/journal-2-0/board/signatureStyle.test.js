// The UCT Signature rules the boards keep, read off the source: names are sentence case, and gold marks only what
// is current, chosen or focused (never decoration).
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import catalogue from './catalogue.json'
import { PARTS } from './parts'
import { PRESETS } from './presets'

// Words that keep a capital inside a name: they are written that way everywhere in the app.
const KEEPS_CAPITAL = new Set(['P&L', 'R', 'Compass'])
const laterCapitals = name => String(name).split(/[\s,:()/-]+/).slice(1).filter(w => /^[A-Z]/.test(w) && !KEEPS_CAPITAL.has(w))

const css = readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0/board/Board.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }))
const GOLD = /--ut-gold|#c9a84c/i
// [data-in-use]: the in-use dot (docs/uct-signature-style.md 2b), e.g. a widget in the settings rail that has its own settings.
const MARKS_STATE = /\[aria-(selected|pressed|checked|current)='?(true|page)'?\]|:focus-visible|\[data-in-use\]/
// gold in a rule any of whose selectors is a resting element (not current, chosen or focused)
const isDecoration = r => GOLD.test(r.body) && !r.selector.split(',').every(sel => MARKS_STATE.test(sel))

describe('UCT Signature on the boards', () => {
  it('every name a member reads is sentence case', () => {
    const names = [
      ...catalogue.widgets.map(w => w.name), ...catalogue.groups,
      ...PRESETS.map(p => p.name), ...PARTS.map(p => p.name),
    ]
    expect(names.length).toBeGreaterThan(150)
    const wrong = names.filter(n => !/^[A-Z0-9]/.test(n) || laterCapitals(n).length)
    expect(wrong).toEqual([])
  })

  it('CONTROL: a Title Case name is seen, and the kept capitals are not', () => {
    expect(laterCapitals('Net By Setup')).toEqual(['By', 'Setup'])
    expect(laterCapitals('Net P&L by setup, in R')).toEqual([])
  })

  it('gold is only on what is current, chosen or focused', () => {
    expect(rules.length).toBeGreaterThan(300)
    expect(rules.filter(isDecoration).map(r => r.selector)).toEqual([])
  })

  it('CONTROL: gold on a resting element is decoration, gold on a chosen one is not', () => {
    const resting = { selector: '.title', body: 'color: var(--ut-gold);' }
    const chosen = { selector: ".tab[aria-selected='true'], .x:focus-visible", body: 'color: var(--ut-gold);' }
    expect(isDecoration(resting)).toBe(true)
    expect(isDecoration(chosen)).toBe(false)
    expect(isDecoration({ selector: ".tab[aria-selected='true'], .title", body: 'border-color: #C9A84C;' })).toBe(true)
  })
})

// A piece of the old Journal drawn inside a board widget (PartWidget) wears a board-only skin: each piece's own
// stylesheet ends with rules under `[data-jboard-part]`. Read off those rules: no gold there at all. The short line
// under today (spec 2b.1) is the page's own rule, which a board keeps.
const PIECE_SHEETS = [
  'components/StatsGrid.module.css', '../../components/TileCard.module.css',
]
// These look the same on a page and on a board, so they have no board-only rule: nothing in them may fill with gold.
const SAME_EVERYWHERE = [
  'components/calendar/CalendarHeader.module.css', 'components/calendar/FigureStrip.module.css', 'components/calendar/DayCell.module.css',
  'components/calendar/WeekView.module.css', 'components/calendar/DayRulesChecklist.module.css',
  'surfaces/today/TodayWeekStrip.module.css', 'components/CoachStrip.module.css', 'components/accounts/GoalProgress.module.css',
  'components/metrics/MetricsDashboard.module.css', 'components/PortfolioAttentionBanner.module.css',
  'tabs/TradeJournalTab.module.css', 'components/BookTable.module.css', 'components/BookList.module.css', 'components/TradesTable.module.css',
  'components/HoldingsList.module.css', 'components/FigureLine.module.css', 'components/OpenBookStats.module.css', 'surfaces/TradesSurface.module.css',
]
const rulesOf = (text) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => ({ selector: m[1].trim(), body: m[2] }))
const pieceRules = PIECE_SHEETS.flatMap(f => rulesOf(readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0', f), 'utf8'))
  .filter(r => r.selector.includes('[data-jboard-part]')).map(r => ({ ...r, file: f })))
// The 2px line of the row the board's chart is showing is gold ("here"), and is painted in the row's background: named by what it marks.
const isHere = r => /\[data-on-chart\]|\.here\b/.test(r.selector) && /background-size:\s*2px /.test(r.body)
const goldFill = r => /background[^;]*(--ut-gold|--accent|#dcbb5e)/i.test(r.body) && !isHere(r)
const goldAnywhere = r => /--ut-gold|--accent|#dcbb5e/i.test(r.body)
const isTodayLine = r => /today/i.test(r.selector) && /box-shadow:\s*0 2px 0 var\(--ut-gold\)/.test(r.body)

describe('UCT Signature on the Journal pieces inside a board', () => {
  it('every piece sheet carries board-only rules, and none of them fills with gold', () => {
    for (const f of PIECE_SHEETS) expect(pieceRules.some(r => r.file === f), f).toBe(true)
    expect(pieceRules.filter(goldFill).map(r => `${r.file} ${r.selector}`)).toEqual([])
  })

  it('the only gold on a piece is the short line under today', () => {
    // Written once, on the page's own rule, for the month and for the week strip; a board adds no gold of its own.
    expect(pieceRules.filter(goldAnywhere).map(r => `${r.file} ${r.selector}`)).toEqual([])
    for (const f of ['components/calendar/DayCell.module.css', 'surfaces/today/TodayWeekStrip.module.css']) {
      const rules = rulesOf(readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0', f), 'utf8'))
      expect(rules.filter(isTodayLine).length, f).toBe(1)
    }
  })

  it('the chosen segment and the primary action are restyled wherever the page fills them with gold', () => {
    // every rule of a piece sheet that fills with gold OUTSIDE the board has a board rule for the same class
    for (const f of PIECE_SHEETS) {
      const all = rulesOf(readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0', f), 'utf8'))
      const filled = all.filter(r => !r.selector.includes('[data-jboard-part]') && goldFill(r))
        .flatMap(r => r.selector.split(',').map(x => x.trim().match(/\.([A-Za-z0-9_-]+)/)?.[1])).filter(Boolean)
      const skinned = pieceRules.filter(r => r.file === f).map(r => r.selector).join(' ')
      for (const cls of new Set(filled)) expect(skinned.includes(`.${cls}`), `${f} .${cls}`).toBe(true)
    }
  })

  it('a piece that looks the same on a page and on a board fills nothing with gold', () => {
    for (const f of SAME_EVERYWHERE) {
      const all = rulesOf(readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0', f), 'utf8'))
      expect(all.length, f).toBeGreaterThan(3)
      expect(all.filter(goldFill).map(r => r.selector), f).toEqual([])
    }
  })

  it('a piece reads plain words: the board switches capitals-only labels off', () => {
    // (a market widget, the Charts board's own, is left out: it keeps the Charts look exactly)
    const part = rules.find(r => r.selector === ':is(.part:not([data-market]), .pageHost[data-tone]) *')
    expect(part?.body).toMatch(/text-transform:\s*none\s*!important/)
    expect(rules.find(r => r.selector === ':is(.part, .pageHost[data-tone]) :global(.btn-primary)')?.body).not.toMatch(GOLD)
  })

  it('CONTROL: a gold fill under the board mark is seen', () => {
    const bad = rulesOf(':global([data-jboard-part]) .x { background: var(--ut-gold); }')[0]
    expect(goldFill(bad)).toBe(true)
    expect(isTodayLine(bad)).toBe(false)
    expect(goldFill(rulesOf('tr[data-on-chart] td { background: var(--ut-gold); }')[0])).toBe(true)      // a whole lit row is a fill too
  })
})

describe('a board window on a phone, and a widget\'s menu without a pointer', () => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (open) => { const i = code.indexOf(open); let d = 0, j = code.indexOf('{', i); const from = j; do { d += code[j] === '{' ? 1 : code[j] === '}' ? -1 : 0; j += 1 } while (d > 0); return i < 0 ? '' : code.slice(from, j) }
  it('the window is a sheet on the modal rung at phone width (over the floating Log button and the orb)', () => {
    const phone = block('@media (max-width: 640px)')
    expect(phone).toMatch(/\.panel\s*\{[^}]*z-index:\s*var\(--z-modal/)
  })
  it('with no hover, the menu button is always shown', () => {
    expect(block('@media (hover: none)')).toMatch(/\.wBtn\s*\{[^}]*opacity:\s*1/)
  })
  it('CONTROL: a block that is not in the sheet reads as empty', () => {
    expect(block('@media (max-width: 12345px)')).toBe('')
  })
})

describe('a narrow card (a tablet) fits its figures', () => {
  const views = readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0/components/notebook/widgets/builtViews/builtViews.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  it('the widget\'s inner box is a size container, and a narrow one drops the line under the figures', () => {
    expect(rules.find(r => r.selector === '.wInner' && /container-type:\s*inline-size/.test(r.body))).toBeTruthy()
    const at = views.indexOf('@container (max-width: 250px)')
    expect(at).toBeGreaterThan(-1)
    expect(views.slice(at, at + 200)).toMatch(/\.figFoot\s*\{\s*display:\s*none/)
  })
})
