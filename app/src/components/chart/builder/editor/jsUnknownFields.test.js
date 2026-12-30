// (2026-12-29) `jsUnknownFields.js`: the Code tab names a field nothing holds. What `bar`, `bar.day`, `bar.session` and
// each helper's answer hold is read from the real sandbox, so a member added to the runtime can never be called unknown.
import fs from 'fs'
import path from 'path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { taHelpers } from './jsApi'
import { unknownFields, unknownFieldNotes, fieldsOf, codeOnly, MAX_FIELD_NOTES } from './jsUnknownFields'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const BARS = Array.from({ length: 320 }, (_, i) => {
  const c = 100 + 12 * Math.sin(i / 9) + 5 * Math.sin(i / 2.3)
  return { t: Date.UTC(2024, 0, 1 + i) / 1000, o: c - 1, h: c + 2, l: c - 2, c, v: 1000 + (i % 37) }
})
const listed = (expr) => runScript(Q, `indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
  const got = ${expr}
  if (bar.isLast) bar.table('names', 'top_right', got.map((k) => [k]))
  return { x: 1 } } })`, { bars: BARS, inputs: {} }).drawings[0].cells.map((c) => c.props.text)
const program = (body, head = 'compute(bar)') => `indicator({ outputs: { x: {} }, ${head} {\n${body}\n} })`
const notes = (body, head) => unknownFields(program(body, head)).map((n) => n.note)

describe('a field the bar does not hold', () => {
  it('is named with its line and what was probably meant', () => {
    expect(unknownFieldNotes(program('const a = bar.close\nreturn { x: bar.prevClose }'))).toEqual(
      ['Line 3: bar.prevClose is not something a bar holds, so it is always empty. Did you mean bar.close[1]?'])
    expect(notes('return { x: bar.volum }')[0]).toMatch(/Did you mean bar\.volume\?$/)
    expect(notes('return { x: b.vol }', 'compute: (b) =>')[0]).toMatch(/^b\.vol .*Did you mean b\.volume\?$/)
    expect(notes('return { x: bar.zzqqxx }')[0]).toMatch(/Type bar\. to see what it holds\.$/)
  })

  it('⛔ CONTROL: nothing the runtime gives a bar, its day or its session is ever named', () => {
    for (const [on, expr] of [['bar', 'Object.getOwnPropertyNames(bar)'], ['bar.day', 'Object.keys(bar.day || {})'], ['bar.session', 'Object.keys(bar.session)']]) {
      const names = listed(expr)
      expect(names.length, on).toBeGreaterThan(4)
      expect(notes(names.map((k) => `use(${on}.${k});`).join('\n')), on).toEqual([])
    }
  })

  it('⛔ CONTROL: the program’s own names, a call, a comment, a text and another object are left alone', () => {
    expect(notes('bar.mine = 1; bar.count2 += 1\nreturn { x: bar.mine + bar.count2 }')).toEqual([])
    expect(notes('return { x: bar.smaa(1) }')).toEqual([])                       // the run says that one itself
    expect(notes("// bar.prevClose\n/* bar.date */ const s = 'bar.vol', o = { bar: { date: 1 } }\nreturn { x: o.bar.date }")).toEqual([])
    expect(notes('return { x: rows.filter((bar) => bar.date).length }')).toEqual([])
    expect(notes('const f = (bar) => bar.date\nreturn { x: f({}) }')).toEqual([])
    expect(notes('for (const bar of rows) use(bar.date)\nreturn { x: 1 }')).toEqual([])
    expect(unknownFields('indicator({ compute({ close }) { return { x: close } } })')).toEqual([])
    for (const junk of ['', null, 'compute(', 'indicator({ compute(bar) { return { x: bar.ta.macd(']) expect(unknownFields(junk)).toEqual([])
  })
})

describe('a field a helper’s answer does not hold', () => {
  it('straight off the call, through a variable, and taken apart', () => {
    const said = 'bar.ta.macd(...) has no histogram, so it is always empty. Did you mean hist? It holds macd, signal and hist.'
    expect(notes("return { x: bar.ta.macd('close', 12, 26, 9).histogram }")).toEqual([said])
    expect(notes("const m = bar.ta.macd(bar.close)\nreturn { x: m.histogram }")).toEqual([said])
    expect(notes("const { macd, histogram } = bar.ta.macd('close')\nreturn { x: histogram }")).toEqual([said])
    expect(notes("return { x: bar.day.previousClose }")[0]).toMatch(/^bar\.day has no previousClose/)
    expect(notes("return { x: bar.session.isRegular ? 1 : 0 }")[0]).toMatch(/^bar\.session has no isRegular, so it is always empty\./)
    expect(notes("return { x: bar.session.ispre ? 1 : 0 }")).toEqual(['bar.session has no ispre, so it is always empty. Did you mean ispremarket?'])
  })

  it('⛔ CONTROL: every field each helper answers in the sandbox is known, and a plain number is not looked at', () => {
    const args = { macd: "'close'", bb: "'close', 20", kc: "'close'", eventStats: "'close'", divergence: "'close'", marketCycle: "{ symbol: null }" }
    const objects = taHelpers().filter((r) => fieldsOf(r.returns))
    expect(objects.length).toBeGreaterThan(15)
    let seen = 0
    for (const r of objects) {
      if (r.name === 'marketCycle') continue                                    // it reads another symbol
      const keys = listed(`(() => { const v = bar.ta.${r.name}(${args[r.name] || ''}); return v ? Object.keys(v) : [] })()`)
      if (!keys.length) continue
      seen += 1
      expect(notes(`const v = bar.ta.${r.name}(${args[r.name] || ''})\n${keys.map((k) => `use(v.${k});`).join('\n')}`), r.name).toEqual([])
    }
    expect(seen).toBeGreaterThan(12)
    expect(notes("const a = bar.ta.sma('close', 5)\nreturn { x: a.foo }")).toEqual([])
  })

  it('⛔ CONTROL: a name the program uses twice is not guessed at', () => {
    expect(notes("let m = bar.ta.macd('close'); m = { histogram: 1 }\nreturn { x: m.histogram }")).toEqual([])
    expect(notes("const m = bar.ta.macd('close')\nconst f = (m) => m.histogram\nreturn { x: f({}) }")).toEqual([])
    expect(notes("const h = bar.ta.macd('close').hist\nreturn { x: h.foo }")).toEqual([])
  })
})

it('⛔ CONTROL: the programs members are shown as examples have no such field', () => {
  const doc = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '../api/data/js_capability_examples.json'), 'utf8'))
  const sources = []
  const walk = (v) => { if (typeof v === 'string') { if (/\bcompute\b/.test(v) && /indicator\s*\(/.test(v)) sources.push(v) } else if (v && typeof v === 'object') Object.values(v).forEach(walk) }
  walk(doc)
  expect(sources.length).toBeGreaterThan(10)
  for (const s of sources) expect(unknownFields(s), s.slice(0, 80)).toEqual([])
})

it('a few at most, in the program’s order, each once', () => {
  const body = ['aaa1', 'aaa2', 'aaa3', 'aaa4', 'aaa5', 'aaa1'].map((k) => `use(bar.q${k})`).join('\n')
  expect(unknownFields(program(body)).length).toBe(5)
  expect(unknownFieldNotes(program(body)).length).toBe(MAX_FIELD_NOTES)
  expect(unknownFieldNotes(program(body))[0]).toMatch(/^Line 2: /)
  expect(codeOnly("a // b\n'c'").length).toBe(10)
  expect(fieldsOf('{value, rows: [{a, b}], x: number}')).toEqual(['value', 'rows', 'x'])
})
