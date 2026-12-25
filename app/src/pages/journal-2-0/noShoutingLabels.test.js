// UCT Signature 1.3 (docs/uct-signature-style.md): plain words in sentence case. A label set in capitals by the
// stylesheet is the old look, and the Journal had 97 of them. Capitals stay where a member TYPES A TICKER, and on the
// options "cr" / "dr" tag, which is an abbreviation.
//
// `readdirSync`, not `fs.globSync`: the test machines run Node 20.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(globalThis.process.cwd(), 'src/pages/journal-2-0')
const CAPITALS_ALLOWED = new Set([
  'EmptyNamesAsk.module.css .input',
  'FirstRunSheet.module.css .input',
  'NoteEditorPage.module.css .tickerInput',
  'SetupsBoard.module.css .firstPlanInput',
  'SizeCalcBlock.module.css .symbol',
  'OptionStrategiesSection.module.css .entryTag',
])

function capitals(css, file) {
  const out = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (/text-transform:\s*uppercase/.test(m[2])) for (const s of m[1].split(',')) out.push(`${file} ${s.trim()}`)
  }
  return out
}

describe('labels in the Journal are sentence case', () => {
  const files = readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.module.css'))
  const found = files.flatMap((f) => capitals(readFileSync(join(ROOT, f), 'utf8'), f.split(/[\\/]/).pop()))

  it('reads the Journal\'s stylesheets', () => {
    expect(files.length).toBeGreaterThan(150)
    expect(capitals('.a, .b { text-transform: uppercase; }', 'x.css')).toEqual(['x.css .a', 'x.css .b'])
  })

  it('no stylesheet sets a label in capitals', () => {
    expect(found.filter((f) => !CAPITALS_ALLOWED.has(f))).toEqual([])
  })

  it('every allowed place still exists, so the list cannot go stale', () => {
    expect([...CAPITALS_ALLOWED].filter((f) => !found.includes(f))).toEqual([])
  })
})

// "Add Trade", "This Month", "Win Rate": Every Word Capitalised is the old look too. A name (UCT Intelligence, Model
// Book, Google Keep, a note template's title) keeps its capitals, so the labels that were changed are named here.
const OLD_LABELS = [
  'A+ Risk Multiplier', 'Account Size', 'Account Value', 'Active Stop', 'Add Option Strategy', 'Add Position',
  'Add Trade', 'All Accounts', 'All Time', 'Analyst Ratings', 'B/E Sell', 'Bar Low / High',
  'Breakeven Stop', 'Brokerage Connections', 'Brokerage Sync is a premium feature.', 'Buying Power', 'By Setup', 'By Symbol',
  'Close Notes', 'Community Sharing', 'Connected Apps', 'Credit vs Debit Structures', 'Day of Week', 'Days Held',
  'Entry Date', 'Entry Price', 'Equity Curve', 'Equity vs Options', 'Exit Date', 'Exit Fees',
  'Exit Price', 'Fees / Commissions', 'Full Trade Log', 'Generate Report', 'Go to Closed Trades', 'Go to Open Positions',
  'Hourly Performance', 'Import Trades from CSV', 'Keyboard Shortcuts', 'Last Month', 'Log Trade', 'Long vs Short',
  'Margin Used', 'Market Value', 'Max Drawdown', 'Max Risk', 'Net Credit', 'Net Debit',
  'Net Deposits', 'Save Settings', 'Daily Loss Limit', 'Default Position Size', 'Shares to Close', 'Net Withdrawals', 'New Account', 'Note Connectors is a premium feature.', 'Open Portfolio Settings', 'Open Positions',
  'Original Stop', 'P&L Distribution', 'P&L Histogram', 'P&L by Setup', 'P&L by Strategy Type', 'P&L by Symbol',
  'Share to Floor', 'Stop Dist', 'Stop Price', 'Summary Stats', 'This Month', 'This Week',
  'Toggle Filters panel', 'Total Trades', 'Trading Report', 'Undo Replace all', 'Win Rate', 'Win/Loss Streaks',
  'Your First Edge Report', 'Your Position',
  'Thesis Status', 'Research Type', 'Review Date', 'Linked Trade', 'Exposure Backdrop', 'Exposure-Backdrop',
]
const withoutComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const oldLabelsIn = src => OLD_LABELS.filter(l => new RegExp(`(?<![A-Za-z])${l.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![A-Za-z])`).test(src))

describe('labels are plain sentences', () => {
  it('no page brings a Capitalised Label back', () => {
    const pages = readdirSync(ROOT, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => /\.jsx?$/.test(f) && !/\.test\.|__|lib\/notebookTemplates\.js$/.test(f))
    expect(pages.length).toBeGreaterThan(300)
    expect(pages.flatMap(f => oldLabelsIn(withoutComments(readFileSync(join(ROOT, f), 'utf8'))).map(l => `${f}: ${l}`))).toEqual([])
  })
  it('CONTROL: one is seen when it is there', () => {
    expect(oldLabelsIn('<h2>Add Trade</h2>')).toEqual(['Add Trade'])
    expect(oldLabelsIn('<h2>Add trade</h2>')).toEqual([])
  })
})
