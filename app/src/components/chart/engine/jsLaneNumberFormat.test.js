// (2026-12-18, picture dev set P014) A SCRIPT FORMATS A NUMBER WITH THE LANGUAGE'S OWN CALL. The sandbox is QuickJS, which
// has no Intl: `(418559.8445).toLocaleString('en-US', { maximumFractionDigits: 2 })` ignored its options and a table cell
// read "+418559.8445419643%". The prelude gives numbers the en-US formatting a member's script expects.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox() })

/** What the sandbox makes of each expression, read back from a table's cells. */
const said = (exprs) => {
  const rows = exprs.map((e) => `[String(${e})]`).join(', ')
  const r = runScript(Q, `indicator({ outputs: { x: {} }, compute(bar) { if (bar.isLast) bar.table('t', 'top_right', [${rows}]); return { x: 1 } } })`, { bars: BARS })
  expect(r.ok !== false, JSON.stringify(r.error || r.refusal || null)).toBe(true)
  const t = r.drawings.find((d) => d.kind === 'table')
  return JSON.stringify(t).match(/"text":"([^"]*)"/g).map((s) => s.slice(8, -1))
}

describe('number formatting in the script sandbox', () => {
  it('toLocaleString honours grouping and the fraction digits asked for', () => {
    expect(said([
      "(418559.8445419643).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })",
      '(1234567.891).toLocaleString()',
      "(0.5).toLocaleString('en-US', { minimumFractionDigits: 2 })",
      "(1234.5).toLocaleString('en-US', { maximumFractionDigits: 0 })",
      "(-9876.543).toLocaleString('en-US', { maximumFractionDigits: 1 })",
      "(1234.5).toLocaleString('en-US', { useGrouping: false })",
    ])).toEqual(['418,559.84', '1,234,567.891', '0.50', '1,235', '-9,876.5', '1234.5'])
  })

  it('percent and currency styles, and Intl.NumberFormat, read as a browser writes them', () => {
    expect(said([
      "(0.1234).toLocaleString('en-US', { style: 'percent', maximumFractionDigits: 1 })",
      "(1234.5).toLocaleString('en-US', { style: 'currency', currency: 'USD' })",
      "new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(67184.4189)",
      "[1500.5].map(new Intl.NumberFormat('en-US').format)[0]",          // `format` handed on by itself, as scripts do
    ])).toEqual(['12.3%', '$1,234.50', '67,184.42', '1,500.5'])
  })

  it('CONTROL: toFixed and a number that is not one are untouched', () => {
    expect(said(['(3.14159).toFixed(2)', '(NaN).toLocaleString()', '(1/0).toLocaleString()'])).toEqual(['3.14', 'NaN', '∞'])
  })
})
