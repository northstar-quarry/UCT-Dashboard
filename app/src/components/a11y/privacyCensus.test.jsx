// app/src/components/a11y/privacyCensus.test.jsx
//
// Privacy mode's census rail (components/a11y/__tests__/privacyCensus.js): every member-money figure in the member's surfaces
// carries the privacy mask, or its line says why it needs none. A new figure without the mark fails here by file and
// line. Market prices are never masked: they are annotated `privacy: price`, never wrapped.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { uncovered } from './__tests__/privacyCensus'
import { render } from '@testing-library/react'
import { applyPrivacy, hideIfPrivate, PRIVACY_MASK, splitDollars } from '../../lib/privacyMode'
import PrivateDollars from './PrivateDollars'

const SRC = join(process.cwd(), 'src')
/** The member's own-money surfaces: the whole Journal tree, and the dashboard's Journal and Compass tiles. */
const SCOPE = ['pages/journal-2-0', 'components/tiles/JournalSnapshotTile.jsx', 'components/tiles/CompassTodayTile.jsx']
/** Pages in the Journal tree that show someone's PUBLISHED figures on purpose, not the viewer's own money. */
const PUBLIC_PAGES = new Set([
  'pages/journal-2-0/TrackRecordPage.jsx', // a member's public track record, published by them for visitors
])

function walk(p, out = []) {
  const abs = join(SRC, p)
  if (statSync(abs).isFile()) { out.push(p); return out }
  for (const name of readdirSync(abs)) {
    if (name === '__tests__' || name === '__fixtures__' || name === '__snapshots__') continue
    walk(`${p}/${name}`, out)
  }
  return out
}
/** Fields: what the member is typing, in a window opened for it. There a bare `money` puts a dollar sign in the box. */
const FIELDS = new Set(['NumberField', 'NumberBox', 'NumberSetting'])
/** Where a component used in file `p` is written: the file itself, or the one its import names. */
function sourceOf(p, src, name) {
  if (new RegExp(`function ${name}\\(`).test(src)) return src
  // (the list between the braces may run over several lines)
  const from = new RegExp(`import (?:${name}\\b|[^'\\n]*\\{[^}]*\\b${name}\\b)[^']*'(\\.[^']*)'`).exec(src)?.[1]
  const at = from && ['', '.jsx'].map((end) => join(SRC, dirname(p), from + end)).find((f) => existsSync(f) && statSync(f).isFile())
  return at ? readFileSync(at, 'utf8') : ''
}
const files = SCOPE.flatMap((p) => walk(p))
  .filter((p) => /\.jsx$/.test(p) && !/\.(test|spec)\.jsx$/.test(p) && !PUBLIC_PAGES.has(p))

describe('privacy census: every member-money figure is masked when privacy mode is on', () => {
  it('the census reads the real tree (control: it finds the Journal and the formatter calls in it)', () => {
    expect(files.length).toBeGreaterThan(200)
    const withMoney = files.filter((p) => /fmtSignedDollar\(|moneySigned\(/.test(readFileSync(join(SRC, p), 'utf8')))
    expect(withMoney.length).toBeGreaterThan(20)
  })

  it('no member-money formatter call renders outside data-private (or without a `privacy:` reason)', () => {
    const leaks = []
    for (const p of files) {
      for (const hit of uncovered(readFileSync(join(SRC, p), 'utf8'))) leaks.push(`${p}:${hit}`)
    }
    expect(leaks).toEqual([])
  })

  it('`numCell` marks the figures of a note\'s widgets itself, so handing it a formatter by name is enough', () => {
    const frame = readFileSync(join(SRC, 'pages/journal-2-0/components/notebook/widgets/SnapshotFrame.jsx'), 'utf8')
    expect(frame).toMatch(/export function numCell\([^]*?return fmt === fmtMoneySigned \? <span data-private>\{fmt\(value\)\}<\/span> : fmt\(value\)\n\}/)
  })

  it('every image or file export of the member\'s money is held behind PrivacyShareNote while the mode is on', () => {
    const EXPORT = /render\w*CardPng\(|downloadBlob\(/
    const sites = files.filter((p) => EXPORT.test(readFileSync(join(SRC, p), 'utf8')))
    // control: the four image cards and the tax CSV are found
    expect(sites.length).toBeGreaterThanOrEqual(5)
    const unheld = sites.filter((p) => {
      const src = readFileSync(join(SRC, p), 'utf8')
      return !/<PrivacyShareNote\b/.test(src) || !/usePrivacyOn\(\)/.test(src)
    })
    expect(unheld).toEqual([])
  })

  it('a calendar whose cell colour is the result neutralises it (data-private-tone + a rule that beats the inline heat)', () => {
    const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8')
    const rule = /:root\[data-privacy="on"\] \[data-private-tone\]\s*\{([^}]*)\}/.exec(tokens)?.[1] || ''
    expect(rule).toMatch(/background:\s*var\(--bg-surface\)\s*!important/)
    // The colour is an inline fill: `background: bg`, or the whole tile `dayTile()` makes (its fill and the ink on it).
    const FILL = /style=\{(?:\{\s*background:\s*bg\b|dayTile\(|tile\b)/
    const heat = files.filter((p) => FILL.test(readFileSync(join(SRC, p), 'utf8')))
    expect(heat.length).toBeGreaterThanOrEqual(3)   // control: DayCell, WeekView, YearView
    const bare = heat.filter((p) => {
      const lines = readFileSync(join(SRC, p), 'utf8').split(/\r?\n/)
      return lines.some((l, i) => FILL.test(l) && !/data-private-tone/.test(lines.slice(i - 1, i + 2).join(' ')))
    })
    expect(bare).toEqual([])
  })

  it('every component handed `isPrivate`, `privateCols` or a bare `money` really marks what it renders', () => {
    const broken = []
    let checked = 0
    for (const p of files) {
      const src = readFileSync(join(SRC, p), 'utf8')
      const names = new Set([...src.matchAll(/<([A-Z]\w*)(?=\s)(?:[^<>{}]|\{(?:[^{}]|\{[^{}]*\})*\})*?\s(?:isPrivate|privateCols|money(?=[\s/>]))/g)].map((m) => m[1]))
      for (const name of names) {
        if (FIELDS.has(name)) continue
        checked++
        const home = sourceOf(p, src, name)
        const def = new RegExp(`function ${name}\\(\\{[^}]*\\b(isPrivate|privateCols|money)\\b(?:: (\\w+))?`).exec(home)
        const marks = def && (def[1] === 'privateCols'
          ? /data-private=\{privateCols\.includes\(j\) \|\| undefined\}/.test(home)
          : new RegExp(`data-private(?:-chart)?=\\{${def[2] || def[1]} \\|\\| undefined\\}`).test(home))
        if (!marks) broken.push(`${p}: <${name}> takes ${def ? def[1] : 'the prop'} but does not mark its value`)
      }
    }
    expect(checked).toBeGreaterThanOrEqual(8)   // control: Figure, Chart, Metric, StatBlock, Stat... are found
    expect(broken).toEqual([])
  })

  it('hideIfPrivate (text the CSS mask cannot reach: toasts, live regions, titles) masks only while the mode shows', () => {
    const html = document.documentElement
    applyPrivacy(html, true)
    expect(hideIfPrivate('+$1,234.00')).toBe(PRIVACY_MASK)
    applyPrivacy(html, false)
    expect(hideIfPrivate('+$1,234.00')).toBe('+$1,234.00')
  })

  it('a sentence the server wrote about the member\'s money masks its dollar figures and keeps its words', () => {
    expect(splitDollars("You're down $1,240 today, -$3.50 fees, +$2.1k week")).toEqual([
      { text: "You're down ", money: false }, { text: '$1,240', money: true }, { text: ' today, ', money: false },
      { text: '-$3.50', money: true }, { text: ' fees, ', money: false }, { text: '+$2.1k', money: true },
      { text: ' week', money: false },
    ])
    const { container } = render(<PrivateDollars text="You're down $1,240 today" />)
    expect([...container.querySelectorAll('[data-private]')].map((n) => n.textContent)).toEqual(['$1,240'])
    expect(container.textContent).toBe("You're down $1,240 today")
    // the two places that render such sentences use it
    for (const p of ['pages/journal-2-0/components/InterventionBanner.jsx', 'pages/journal-2-0/components/CoachRows.jsx']) {
      expect(readFileSync(join(SRC, p), 'utf8'), p).toMatch(/<PrivateDollars text=\{\w+\.message\} \/>/)
    }
    // Today's Compass tile renders the server's insight sentences (focus, headline, body): every one goes through it,
    // and no insight's text is rendered bare. (Percents and R multiples stay visible: owner decision 2026-12-23.)
    const tile = readFileSync(join(SRC, 'components/tiles/CompassTodayTile.jsx'), 'utf8')
    // (it renders them with its own maskDollars over splitDollars, not an import of PrivateDollars: bytes, see the tile)
    for (const field of ['todayFocus.body', 'ins.headline', 'ins.body']) {
      expect(tile, field).toMatch(new RegExp(`maskDollars\\(${field.replace('.', '\\.')}\\b`))
    }
    expect(tile).toMatch(/splitDollars\(text \|\| ''\)\.map\(\(p, i\) => \(p\.money \? <span key=\{i\} data-private>/)
    expect(tile).not.toMatch(/(?:>|^)\s*\{(?:ins|todayFocus)\.(?:headline|body)\}/m)   // a bare child, not a prop
  })

  describe('the scanner itself', () => {
    it('flags a bare figure, a sibling that closed its mark, a prop of an unmarked element, a template', () => {
      expect(uncovered('<td className={s.r}>{fmtSignedDollar(t.pnl)}</td>')).toHaveLength(1)
      expect(uncovered('<span data-private>{a}</span> @ {money(t.pnl)}')).toHaveLength(1)
      expect(uncovered('<Stat label="P&L" value={moneySigned(x)} />')).toHaveLength(1)
      expect(uncovered('const s = `P&L $${x.toFixed(2)}`')).toHaveLength(1)
    })
    it('flags a formatter that is handed on by its name, and only then', () => {
      expect(uncovered('<td>{whole(money, x)}</td>')).toHaveLength(1)
      expect(uncovered("<td>{numCell(x, fmtSignedDollar, 'why')}</td>")).toHaveLength(1)
      expect(uncovered('<td data-private>{whole(money, x)}</td>')).toEqual([])
      expect(uncovered("<td>{numCell(x, fmtMoneySigned, 'why')}</td>")).toEqual([])
      expect(uncovered("import {\n  numCell, fmtMoneySigned, money, fmtDay,\n} from './SnapshotFrame'")).toEqual([])
      expect(uncovered('function Stat({ label, money, tone }) {')).toEqual([])
    })
    it('accepts a marked element, a marked ancestor, a private prop, a stated reason, a blurred chart', () => {
      expect(uncovered('<td data-private>{fmtSignedDollar(t.pnl)}</td>')).toEqual([])
      expect(uncovered('<td\n  className={x > 0 ? a : b}\n  data-private\n>\n  <b>{fmtSignedDollar(t.pnl)}</b>\n</td>')).toEqual([])
      expect(uncovered('<Stat label="P&L" isPrivate value={moneySigned(x)} />')).toEqual([])
      expect(uncovered('<span>@ {money(price)}</span> {/* privacy: price */}')).toEqual([])
      expect(uncovered('<div data-private-chart><Chart fmt={(v) => money(v)} /></div>')).toEqual([])
    })
  })
})
