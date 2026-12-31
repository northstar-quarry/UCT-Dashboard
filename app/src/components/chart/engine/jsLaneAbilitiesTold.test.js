// app/src/components/chart/engine/jsLaneAbilitiesTold.test.js
//
// (2026-12-30) AN ABILITY THAT SHIPS IS TOLD TO THE ASSISTANT, OR LEFT OUT ON PURPOSE. Saved indicators inside a program
// (`uses`), small charts and gauges in a table and prices set on the chart all worked, had tests and an example in the Code
// tab, and the assistant was told of none of them: nothing compared what the engine takes with what the writer reads. This
// does, with the names read off the engine's own source (`prelude.js`), never a list kept here:
//   what bar holds, a setting's and an output's types and options, a table's and a cell's options, indicator()'s own keys;
//   against the contract the writer reads (`script_lane_contract.md`) and the table of helpers with its guides (`helperTable.json`).
// The functions of bar.ta and the parts of bar are held to the table by `jsLaneLibrary.test.js`.
// A new name goes in one of those two files, or in LEFT_OUT with the reason.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import TABLE from './jsLane/helperTable.json'
import { PRELUDE } from './jsLane/prelude.js'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const LEFT_OUT = {
  'output option lineStyle': 'another spelling of `style`, taken so a program that writes it still draws',
  'bar member hl2': "told as the source 'hl2' the helpers read; the bar's own is (high + low) / 2",
  'bar member hlc3': "told as the source 'hlc3'",
  'bar member ohlc4': "told as the source 'ohlc4'",
  'bar member log': 'writes to the Code tab for someone reading the program; a member who asked for an indicator never sees it',
}

const CONTRACT = fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'api/data/script_lane_contract.md'), 'utf8')
const toldText = (table = TABLE) => [CONTRACT, ...['ta', 'bar', 'tools'].flatMap((k) => table[k].map((row) => row.join(' '))),
  ...Object.values(table.gated).map((g) => g.say || '')].join('\n')
const without = (key) => ({ ...TABLE, gated: Object.fromEntries(Object.entries(TABLE.gated).filter(([k]) => k !== key)) })

const between = (from, to) => { const i = PRELUDE.lastIndexOf(from); expect(i, from).toBeGreaterThan(-1); return PRELUDE.slice(i, PRELUDE.indexOf(to, i)) }
const names = (text, rx) => [...new Set([...text.matchAll(rx)].map((m) => m[1]))].sort()
const quoted = (name) => { const m = new RegExp(`var ${name} = \\[(.*?)\\]`).exec(PRELUDE); expect(m, name).toBeTruthy(); return names(m[1], /"(\w+)"/g) }

let onBar = []
beforeAll(async () => {
  const Q = await loadSandbox()
  const bars = [1, 2, 3].map((i) => ({ t: `2026-03-0${i + 1}`, o: 10, h: 11, l: 9, c: 10, v: 100 }))
  const r = runScript(Q, `indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
    if (bar.isLast) bar.table('n', 'top_right', Object.keys(bar).map((k) => [k])); return { x: 1 } } })`, { bars, tf: 'D' })
  onBar = r.drawings[0].cells.map((c) => c.props.text)
})

const setting = (n) => new RegExp(`type: '${n}'|Setting types:[^\\n]*\`${n}\``)
const type = (n) => new RegExp(`type: '${n}'|\`${n}\``)
const option = (n) => new RegExp(`\\b${n}:|\`${n}\`|[{,] ${n}\\b`)
/** kind -> [its names as the engine has them, how a name is told, the fewest names there can be (a reader that finds none fails)] */
const KINDS = () => {
  const table = between('  table: function (id, position, rows, opts)', '\n  },')
  return {
    'bar member': [onBar, (n) => new RegExp(`\\bbar\\.${n}\\b|^${n}\\(`, 'm'), 20],
    'setting type': [[...new Set([...names(PRELUDE, /\bd\.type === "([a-z]+)"/g), ...quoted('__NUM_INPUTS').filter((n) => n !== 'number'), 'bool', 'color'])], setting, 10],
    'output type': [quoted('__OUT_TYPES'), type, 10],
    'output option': [names(PRELUDE, /\bod\.([a-zA-Z]+)/g), option, 20],
    'table option': [names(table, /\bo\.([a-zA-Z]+)/g), option, 4],
    'cell option': [names(table, /\bspec\.([a-zA-Z]+)/g), option, 8],
    'indicator() key': [names(between('function indicator(def)', '\n}'), /\bdef\.([a-zA-Z]+)/g), option, 6],
  }
}
const untold = (text) => Object.entries(KINDS()).flatMap(([kind, [all, told]]) => all.filter((n) => !told(n).test(text)).map((n) => `${kind} ${n}`))

describe('what a program can do is what the assistant is told', () => {
  it('each kind of name is read off the engine (none of them empty)', () => {
    for (const [kind, [all, , least]] of Object.entries(KINDS())) expect(all.length, kind).toBeGreaterThanOrEqual(least)
  })
  it('every one is told, or left out for a stated reason', () => {
    expect(untold(toldText()).filter((n) => !LEFT_OUT[n])).toEqual([])
  })
  it('nothing left out is told after all, or gone from the engine', () => {
    expect(Object.keys(LEFT_OUT).filter((n) => !untold(toldText()).includes(n))).toEqual([])
  })
  it('CONTROL: without its guide, each of the three is seen to be missing', () => {
    expect(untold(toldText(without('uses')))).toEqual(expect.arrayContaining(['bar member use', 'indicator() key uses']))
    expect(untold(toldText(without('cells')))).toEqual(expect.arrayContaining(['cell option spark', 'cell option meter']))
    expect(untold(toldText(without('placed')))).toContain('setting type price')
  })
})
