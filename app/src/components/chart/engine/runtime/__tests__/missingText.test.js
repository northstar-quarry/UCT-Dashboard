// app/src/components/chart/engine/runtime/__tests__/missingText.test.js
//
// ─── WHAT A NAME DECLARED `na` PRINTS: A TEXT NOTHING, A NUMBER "NaN" ─────────
//
// `string e = na` / `str.tostring(e)` is "" on TradingView and `str.format("<{0}>", e)` is "<>" (`hist-check-48`, NYSE:RDDT 1D); a `float` in the same
// place is "NaN" (`hist-check-39`). Both engines printed the text as "NaN", and the page printed the number as nothing in a `str.format`.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition.js'
import { objectReaderFor } from '../../objectColumns.js'
import { evaluateObjects } from '../../objectRuntime.js'
import { toRenderState } from '../../objectRenderState.js'

vi.setConfig({ testTimeout: 60000 })
beforeEach(openDoor)
afterEach(closeDoor)

const bars = walk(5, 80)
const HEAD = '//@version=5\nindicator("t", overlay = true)\nplot(close)\n'
const page = (body) => {
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_missing', name: 't' })
  expect(d.ok, d.reason).toBe(true)
  const reader = objectReaderFor(d.definition, bars, { tf: 'D', symbol: { ticker: 'AAA', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: true })
  const r = evaluateObjects(reader.program, { barCount: bars.length, readNode: reader.readNode, readTime: reader.readTime, readUnknown: reader.readUnknown })
  return toRenderState(r.live, { bars, tf: 'D' }).labels.map((l) => l.text)
}
// (a list grown by a loop is the run's alone, so the whole script goes there)
const run = (body) => {
  const r = paste(`${HEAD}a = array.new_float(0)\nfor i = 0 to bar_index % 3\n    array.push(a, i)\nplot(array.size(a))\n${body}`, { bars })
  expect(r.ok, r.reason).toBe(true)
  return r.objects.live.map((o) => o.props.text)
}
const show = (text) => `if barstate.islast\n    label.new(bar_index, high, ${text})`

it.each([
  ['a text', 'string e = na\n', 'str.tostring(e) + "|" + str.format("<{0}>", e) + "|" + e', '|<>|'],
  ['a number', 'float e = na\n', 'str.tostring(e) + "|" + str.format("<{0}>", e)', 'NaN|<NaN>'],
  ['a whole number, through a pattern', 'int e = na\n', 'str.format("<{0,number,#.#}>", e)', '<NaN>'],
  ['a text through another name', 'string e = na\nstring d = e\n', 'str.tostring(d) + str.format("[{0}]", d)', '[]'],
  ['a function\'s own', 'f() =>\n    string e = na\n    float q = na\n    str.tostring(e) + str.format("{0}+{1}", e, q)\n', 'f()', '+NaN'],
  ['still missing', 'string e = na\n', 'na(e) ? "yes" : "no"', 'yes'],
])('%s, on the page and in the run', (_, before, text, want) => {
  expect(page(before + show(text)), 'the page').toEqual([want])
  expect(run(before + show(text)), 'the run').toEqual([want])
})

const load = (id) => JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', `tests/fixtures/vendor/harness/${id}.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map((r) => ({ t: new Date(r[0] * (r[0] < 1e11 ? 1000 : 1)).toISOString().slice(0, 10), o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))

it('an empty session is no session: `time("W", "")` is the week\'s own opening (hist-check-36, 692 days)', () => {
  const cap = load('hist-check-36-rddt-1d-2026-12-22')
  const at = cap.study.plots.findIndex((p) => p.title === 'd3')
  const place = new Map(cap.bars.rows.map((b, i) => [b[0], i]))
  const want = cap.plotValues.rows.map((r) => r[at + 1])
  const r = paste(cap.source.text, { bars: barsOf(cap), symbol: 'RDDT' })
  expect(r.ok, r.reason).toBe(true)
  const got = cap.plotValues.rows.map((row) => r.plots[at][place.get(row[0])])
  expect(want.length).toBe(692)
  expect(want.filter((v, i) => v !== null && !(Math.abs(got[i] - v) <= 1e-6)).length).toBe(0)
  expect(want.filter((v) => v !== null).length).toBeGreaterThan(600)
})

it('`ta.highestbars` over a request only the run can answer is still the run\'s (hist-check-445 H)', () => {
  const cap = load('hist-check-445-rddt-1d-2026-12-24')
  const at = cap.study.plots.findIndex((p) => p.title === 'H')
  const want = cap.plotValues.rows.map((r) => r[at + 1])
  const r = paste(cap.source.text, { bars: barsOf(cap), symbol: 'RDDT' })
  expect(r.ok, r.reason).toBe(true)
  expect(want.filter((v, i) => v !== null && r.plots[at][i] !== v).length).toBe(0)
  expect(want.filter((v) => v !== null).length).toBeGreaterThan(600)
})
