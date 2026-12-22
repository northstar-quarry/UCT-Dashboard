// app/src/components/chart/builder/authoring/tablePlace.reply.test.js
//
// ⭐⭐ (2026-12-22, set n capability-N086) THE REPLY NEVER NAMES A CORNER THE TABLE DID NOT GET. A member who names no place
// leaves the corner to the chart (`tablePlace.js`, `engine/objectTableCorner.js`); the assistant still wrote "top_right" and
// said "a table at the top right", and the chart drew it at the bottom right. The rule is not touched here: a corner the
// member named is kept, on every lane, and said as the assistant said it.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeAll } from 'vitest'
import { modelTurn } from './authoringSession'
import { newAuthoringState } from './index'
import { parseFormula } from '../../engine/ast/parse'
import { tableSpecOfDefinition } from './tables'
import { saidWithoutCorner, saidOfTables, cornerMetaOf, cornerLine, MOVED_CORNER_LINE, KEPT_CORNER_LINE, FREE_CORNER_LINE } from './tablePlace'
import { definitionFromScript } from './jsScriptAnswer'
import { tablePositionOf } from '../../engine/objectTableLook.js'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { computeFor } from '../../engine/nativeRegistry'
import { warmScriptLane } from '../../engine/scriptColumns'
import { runtimeObjectsOf } from '../../engine/runtime/runtimeObjects.js'
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition'
import '../../engine/jsLane/install.js'

describe('a corner the table did not get leaves the reply', () => {
  const moved = (reply, asked = 'top_right') => saidWithoutCorner(reply, asked, 'auto')
  it('in the ways an assistant says it', () => {
    expect(moved('Two lines mark the levels, with a table at the top right showing the entry and the stop.'))
      .toBe('Two lines mark the levels, with a table showing the entry and the stop.')
    expect(moved('A top-right table shows the share count.')).toBe('A table shows the share count.')
    expect(moved('The upper right table lists each level.')).toBe('The table lists each level.')
    expect(moved('A table at top right shows the budget; lines mark the levels.')).toBe('A table shows the budget; lines mark the levels.')
    expect(moved('It adds a table in the top right-hand corner of the chart, with one row per level.')).toBe('It adds a table, with one row per level.')
    expect(moved('An upper-left table of three rows.', 'top_left')).toBe('A table of three rows.')
    expect(moved('The table pinned to the bottom centre (five rows) holds the totals.', 'bottom_center')).toBe('The table (five rows) holds the totals.')
  })
  it('a reply that still names it is set right in one sentence, once', () => {
    const once = moved('The table is at the top right. It has five rows.')
    expect(once).toBe(`The table is at the top right. It has five rows. ${MOVED_CORNER_LINE}`)
    expect(moved(once)).toBe(once)
    expect(saidWithoutCorner('Top right is where the table goes.', 'top_right', 'bottom_left')).toBe(`Top right is where the table goes. ${KEPT_CORNER_LINE}`)
  })
  it('CONTROL: nothing else in the reply is touched', () => {
    for (const reply of [
      'A table shows the entry and the stop.',                                        // no corner named
      'A table at the bottom left shows the entry.',                                  // another corner than the one asked for
      'A label sits at the top right of the newest bar. The table has two rows.',     // the corner is not the table's
      'The stop sits in the top third of the range, and a table lists it.',
      '', null, undefined]) expect(moved(reply), String(reply)).toBe(reply)
    // the table got the corner the assistant asked for, or nobody knows where it went
    expect(saidWithoutCorner('A table at the top right shows it.', 'top_right', 'top_right')).toBe('A table at the top right shows it.')
    expect(saidWithoutCorner('A table at the top right shows it.', 'top_right', undefined)).toBe('A table at the top right shows it.')
    expect(saidWithoutCorner('A table at the top right shows it.', undefined, 'auto')).toBe('A table at the top right shows it.')
    expect(saidWithoutCorner('A table at the top right shows it.', 'sideways', 'auto')).toBe('A table at the top right shows it.')
  })
  it('only a table change that names what was asked moves the words', () => {
    const reply = 'A table at the top right shows it.'
    expect(saidOfTables(reply, [{ kind: 'table-added', position: 'auto', asked: 'top_right' }])).toBe('A table shows it.')
    expect(saidOfTables(reply, [{ kind: 'table-added', position: 'top_right' }])).toBe(reply)
    expect(saidOfTables(reply, [{ kind: 'style-set', position: 'auto', asked: 'top_right' }])).toBe(reply)
    expect(saidOfTables(reply, null)).toBe(reply)
  })
})

// ── through the conversation: what the member reads beside the build ──
const PATCH = 'uct.authoring.patch/1'
const RANGE = parseFormula('high - low').ast
const SAID = 'A line draws the day\'s range, with a table at the top right showing its newest value.'
const answer = (state, ops) => ({ ok: true, turn: 'patch', disposition: 'change', reply: SAID, notUnderstood: [], unavailable: [],
  envelope: { contract: PATCH, baseRevision: state.revision || 0, ops, assumptions: [], disposition: 'change', reply: SAID } })
const BUILD = [{ op: 'create', name: 'Range', placement: 'pane', outputs: [{ key: 'r', label: 'Range', tree: RANGE }] },
  { op: 'set_table', position: 'top_right', cells: [{ row: 0, col: 0, text: 'Range' }, { row: 0, col: 1, output: 'r' }] }]
const turn = async (words) => {
  const st = newAuthoringState()
  const made = await modelTurn(st, () => st, words, { converse: async () => answer(st, BUILD) })
  expect(made.changed, JSON.stringify(made.entries).slice(0, 400)).toBe(true)
  return { said: made.entries[0].said, position: tableSpecOfDefinition(made.state.working).position, change: made.changes.find((c) => c.kind === 'table-added') }
}

describe('the formula lane', () => {
  it('THE CASE: no place named: the chart chooses the corner, and the reply does not name one', async () => {
    const t = await turn('the day\'s range as a line and in a table')
    expect(t.position).toBe('auto')
    expect(t.change).toMatchObject({ position: 'auto', asked: 'top_right' })
    expect(t.said).toBe('A line draws the day\'s range, with a table showing its newest value.')
  })
  it('CONTROL: the member named the corner: it is the table\'s, and the reply says so as written', async () => {
    const t = await turn('the day\'s range as a line and in a table at the top right')
    expect(t.position).toBe('top_right')
    expect(t.change.asked).toBeUndefined()
    expect(t.said).toBe(SAID)
  })
})

// ── the other two lanes: a corner written in the program is the table's ──
const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 20260105 + i, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 1000 + i }))

describe('a JavaScript indicator\'s table', () => {
  let Q
  beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
  const JS = (place) => `indicator({ pane: 'price', outputs: { c: {} }, compute(bar) { if (bar.isLast) { bar.table('a', ${place}, [['Close', bar.close]]); bar.table('b', ${place}, [['High', bar.high]]) } return { c: bar.close } } })`
  const tables = (source, meta = {}) => {
    const def = definitionFromScript({ source }, runScript(Q, source, { bars: BARS }).meta, { id: 'u_corner000001' })
    const live = runtimeObjectsOf(computeFor({ ...def, meta: { ...def.meta, ...meta } }, BARS, {}, { newestBarIsForming: false })).live.filter((o) => o.family === 'table')
    return { places: live.map((o) => o.props.position), chart: tablePositionOf({ ...def, meta: { ...def.meta, ...meta } }, {}) }
  }
  it('is drawn at the corner the program names when the member named one, and two at one corner both stand there (they stack)', () => {
    const named = cornerMetaOf(JS("'bottom_left'"), { words: 'two tables at the bottom left' })
    expect(named).toEqual({})
    expect(tables(JS("'bottom_left'"), named)).toEqual({ places: ['bottom_left', 'bottom_left'], chart: null })
  })
  it('CONTROL: with no place named the chart chooses, whatever the program wrote', () => {
    const free = cornerMetaOf(JS("'bottom_left'"), { words: 'two tables' })
    expect(tables(JS("'bottom_left'"), free).chart).toBe('auto')
    expect(tables(JS('null')).places).toEqual(['auto', 'auto'])
  })
})

describe('a Pine script\'s table', () => {
  const PINE = (place) => ['//@version=5', 'indicator("t", overlay=true)', `var table t = table.new(position.${place}, 1, 1)`,
    'if barstate.islast', '    table.cell(t, 0, 0, "Close")', 'plot(close)'].join('\n')
  const created = (place) => memberPaneDefinition({ source: PINE(place), id: 'u_corner-pine' }).definition
  it('keeps the position it was written with, and the chart never chooses another', () => {
    for (const place of ['bottom_left', 'top_right', 'middle_center']) {
      const def = created(place)
      const made = def.objects.ops.find((o) => o.k === 'create' && o.family === 'table')
      expect(String(made.props.position.value).replace(/^position\./, ''), place).toBe(place)
      expect(tablePositionOf(def, {}), place).toBeNull()
    }
  })
})

describe('the rule this rests on is still written down', () => {
  it('a position anybody named is never moved by the chart', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../engine/objectTableCorner.js'), 'utf8')
    expect(src).toMatch(/A position a script, a conversation or the member named is never moved/)
  })
})

// (2026-12-22, 13 rig grades: "the corner that hides the fewest bars" read as jargon)
describe('the corner is said in a member\'s words', () => {
  it('THE CASE: neither line speaks of bars, and each says the corner may not be the one named', () => {
    expect(MOVED_CORNER_LINE).toBe('The table sits in whichever corner covers the least of your chart, so it may not be the corner named here.')
    expect(FREE_CORNER_LINE).toBe('The table sits in whichever corner covers the least of your chart. "Table position" in its settings puts it where you want it.')
    for (const line of [MOVED_CORNER_LINE, FREE_CORNER_LINE, KEPT_CORNER_LINE]) expect(line).not.toMatch(/fewest|\bbars?\b|hides|\bauto\b|undefined|null|NaN/i)
    expect(cornerLine({ tableCorner: 'free' }, 'The table is in the top right corner.')).toEqual([FREE_CORNER_LINE])
    expect(saidWithoutCorner('The top right is where the table goes.', 'top_right', 'auto')).toBe(`The top right is where the table goes. ${MOVED_CORNER_LINE}`)
  })
  it('CONTROL: a table that kept its place is not told about corners', () => {
    expect(saidWithoutCorner('The top right is where the table goes.', 'top_right', 'bottom_left')).toBe(`The top right is where the table goes. ${KEPT_CORNER_LINE}`)
    expect(saidWithoutCorner('The table is at the top right.', 'top_right', 'top_right')).toBe('The table is at the top right.')
  })
})
