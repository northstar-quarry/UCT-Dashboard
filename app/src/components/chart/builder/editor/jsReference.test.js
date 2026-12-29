// app/src/components/chart/builder/editor/jsReference.test.js
//
// The reference a member reads is held to the REAL sandbox: the output types are the runtime's own list both ways, and
// one program made of every line the reference offers to insert runs, draws and stores every setting.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { checkJs, definitionFromScript } from '../authoring/jsScriptAnswer'
import { DOCUMENTED, OUTPUT_TYPES, SAVED_GROUP, SEARCH_WORDS, SETTING_TYPES, dataGroups, declareData, declareUse, declaredUses, declaredName, everyDeclarationProgram, leadWords, referenceGroups, savedGroup, searchReference } from './jsReference'
import { FORMULA_DATA_READS } from '../../engine/ast/parse.js'
import { checkData } from '../../engine/dataRegistry.js'
import { declarationNotes } from '../authoring/handEdit'
import { barMembers, taHelpers } from './jsApi'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const BARS = Array.from({ length: 40 }, (_, i) => ({ time: new Date(Date.UTC(2025, 0, 2 + i)).toISOString().slice(0, 10), open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 100 }))

describe('the output types', () => {
  it('are exactly the engine’s own list, and each has its row', () => {
    expect(DOCUMENTED.outputs).toEqual([...OUTPUT_TYPES])
    expect(DOCUMENTED.settings).toEqual([...SETTING_TYPES])
    const r = runScript(Q, `indicator({ outputs: { x: { type: 'value' } }, compute(bar) {
      if (bar.isLast) bar.table('t', 'top_right', __OUT_TYPES.map((k) => [k]))
      return { x: 1 } } })`, { bars: BARS, inputs: {} })
    const runtime = r.drawings[0].cells.map((c) => c.props.text)
    expect(runtime.length).toBeGreaterThan(8)
    expect([...OUTPUT_TYPES].sort()).toEqual([...runtime].sort())
  })
  it('⛔ CONTROL: a type that is not on the list runs, is drawn as a plain line, and the Code tab’s check says so', async () => {
    const source = "indicator({ outputs: { x: { type: 'sparkle' } }, compute(bar) { return { x: 1 } } })"
    const r = await checkJs(source, { bars: BARS })
    expect(r.ok).toBe(true)
    expect(definitionFromScript({ source }, r.meta).plots[0].style).toBe('line')
    expect(declarationNotes(r.meta)).toHaveLength(1)
  })
})

describe('every line the reference offers to insert', () => {
  it('runs as one program in the sandbox, and every output is declared as its type', async () => {
    const check = await checkJs(everyDeclarationProgram(), { bars: BARS })
    expect(check).toMatchObject({ ok: true })
    expect(Object.values(check.meta.outputs).map((o) => o.type).sort()).toEqual([...OUTPUT_TYPES].sort())
    expect(declarationNotes(check.meta)).toEqual([])
  })
  it('and every setting reaches the settings panel, as its own kind', async () => {
    const source = everyDeclarationProgram()
    const check = await checkJs(source, { bars: BARS })
    const def = definitionFromScript({ source }, check.meta)
    expect(def.inputs).toHaveLength(SETTING_TYPES.length)
    expect(Object.keys(check.meta.inputs).map((k) => check.meta.inputs[k].type).sort()).toEqual([...SETTING_TYPES].sort())
  })
  it('⛔ CONTROL: one output line or one setting line spoiled is seen (the program is really run and read)', async () => {
    const badOutput = await checkJs(everyDeclarationProgram().replace("type: 'histogram'", "type: 'histogramm'"), { bars: BARS })
    expect(declarationNotes(badOutput.meta)).toHaveLength(1)
    const source = everyDeclarationProgram().replace("type: 'float'", "type: 'decimal'")
    const badSetting = await checkJs(source, { bars: BARS })
    expect(definitionFromScript({ source }, badSetting.meta).inputs).toHaveLength(SETTING_TYPES.length - 1)
    expect(declarationNotes(badSetting.meta)).toHaveLength(1)
    // and a default its type cannot hold is refused by the sandbox itself
    expect((await checkJs(everyDeclarationProgram().replace("default: '0930-1600'", "default: 'all day'"), { bars: BARS })).ok).toBe(false)
  })
})

describe('UCT data', () => {
  const groups = dataGroups()
  const rows = groups.flatMap((g) => g.rows)
  it('every read of the vocabulary the registry serves to a script is listed once, and nothing else is', () => {
    const served = Object.keys(FORMULA_DATA_READS).filter((t) => checkData(t).served)
    expect(served.length).toBeGreaterThan(500)
    expect(rows.map((r) => r.name).sort()).toEqual([...served].sort())
    expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length)
  })
  it('a read inserts as the call that reads it, names what it is, and says which charts serve it', () => {
    const rs = rows.find((r) => r.name === 'EV-FRR-D0')
    expect(rs.insert).toBe("bar.data('EV-FRR-D0')")
    expect(rs.declare).toBe('EV-FRR-D0')
    expect(rs.detail).toMatch(/^on daily/)
    expect(rs.note.length).toBeGreaterThan(5)
    expect(rs.note.length).toBeLessThanOrEqual(160)
    expect(rs.words).toBe(FORMULA_DATA_READS['EV-FRR-D0'].words)
  })
  it('⛔ a program reading a listed id, declared as the reference declares it, RUNS in the sandbox', async () => {
    const id = rows.find((r) => r.name === 'EV-FRR-D0').declare
    const base = "indicator({ name: 'RS', data: [], outputs: { v: { type: 'line' } }, compute(bar) { return { v: READ } } })"
    const edit = declareData(base, id)
    const source = (base.slice(0, edit.at) + edit.insert + base.slice(edit.at)).replace('READ', `bar.data('${id}')`)
    expect(source).toContain("data: ['EV-FRR-D0']")
    expect((await checkJs(source, { bars: BARS })).ok).toBe(true)
    // CONTROL: the same read NOT listed is refused by the sandbox (so the listing is what made it run)
    expect((await checkJs(base.replace('READ', `bar.data('${id}')`), { bars: BARS })).ok).toBe(false)
  })
  it('the search finds a read by the words a member uses for it', () => {
    const all = referenceGroups()
    const names = (q) => searchReference(all, q).flatMap((g) => g.rows.map((r) => r.name))
    expect(names('short interest')).toContain('EV-FSI-D0')
    expect(names('rs rating')).toContain('EV-FRR-D0')
  })
  it('the lead of a read’s words stops at its first aside and is never long', () => {
    expect(leadWords('NYSE advancing less declining issues (UCT’s own breadth counts)')).toBe('NYSE advancing less declining issues')
    expect(leadWords('x'.repeat(400)).length).toBe(158)
    expect(leadWords('RS (a rating)')).toBe('RS (a rating)')
  })
})

describe('listing a read in data: [ ]', () => {
  it('goes at the end of the list: alone in an empty one, after a comma in one that holds ids', () => {
    expect(declareData('indicator({ data: [], x })', 'A')).toEqual({ at: 19, insert: "'A'" })
    expect(declareData("indicator({ data: ['B'], x })", 'A')).toEqual({ at: 22, insert: ", 'A'" })
    expect(declareData("indicator({ data: ['B', ], x })", 'A').insert).toBe(" 'A'")
  })
  it('⛔ nothing when it is already listed (either quote), or the program has no data list', () => {
    expect(declareData("indicator({ data: ['A'] })", 'A')).toBeNull()
    expect(declareData('indicator({ data: ["A"] })', 'A')).toBeNull()
    expect(declareData('indicator({ outputs: {} })', 'A')).toBeNull()
    expect(declareData("indicator({ data: ['AB'] })", 'A')).not.toBeNull()
  })
})

describe('the search words', () => {
  it('each belongs to a helper the lane has', () => {
    const have = new Set(taHelpers().map((r) => r.name))
    for (const name of Object.keys(SEARCH_WORDS)) expect(have.has(name), name).toBe(true)
  })
})

describe('the groups', () => {
  const groups = referenceGroups()
  const by = Object.fromEntries(groups.map((g) => [g.key, g]))
  it('hold every member of bar once, every helper, and one row per output and setting type', () => {
    expect(by.values.rows.length + by.calls.rows.length).toBe(barMembers().length)
    expect(by.ta.rows.map((r) => r.name)).toEqual(taHelpers().map((r) => r.name))
    expect(by.outputs.rows.map((r) => r.name)).toEqual([...OUTPUT_TYPES])
    expect(by.settings.rows.map((r) => r.name)).toEqual([...SETTING_TYPES])
    expect(by.trade.rows.length).toBeGreaterThan(1)
    expect(groups.filter((g) => g.key.startsWith('data-')).map((g) => g.key)).toEqual(dataGroups().map((g) => g.key))
  })
  it('a value inserts as it is read, a function with its arguments, a declaration as its whole line', () => {
    expect(by.values.rows.find((r) => r.name === 'close').insert).toBe('bar.close')
    expect(by.calls.rows.find((r) => r.name === 'past').insert).toBe('bar.past(source, k = 1)')
    expect(by.ta.rows.find((r) => r.name === 'sma').insert).toBe('bar.ta.sma(src, len)')
    expect(by.outputs.rows.find((r) => r.name === 'line').insert).toBe("avg: { type: 'line', label: 'Average', color: '#2962ff' },")
  })
  it('search keeps the rows holding every word, drops empty groups, and an empty search is everything', () => {
    const hit = searchReference(groups, 'moving average')
    const names = hit.flatMap((g) => g.rows.map((r) => r.name))
    for (const n of ['sma', 'ema', 'wma', 'hma', 'vwma']) expect(names, n).toContain(n)
    expect(names).not.toContain('rsi')
    expect(searchReference(groups, 'bollinger').flatMap((g) => g.rows.map((r) => r.name))).toEqual(expect.arrayContaining(['bb', 'bbw']))
    expect(searchReference(groups, '  ')).toBe(groups)
    expect(searchReference(groups, 'zzzzqqqq')).toEqual([])
    expect(searchReference(groups, 'MARKER').some((g) => g.key === 'outputs')).toBe(true)
  })
})

// (2026-12-29) the member's own saved indicators, read with bar.use(name)
describe('your saved indicators', () => {
  const LIST = [
    { def_id: 'u_a', name: 'Slow average', version: 3, usable: true, why: null },
    { def_id: 'u_b', name: "Bob's gap", version: 1, usable: true, why: null },
    { def_id: 'u_c', name: 'RS rating', version: 2, usable: false, why: "RS rating is a script indicator; only a formula's output can be used inside another indicator" },
  ]
  it('one a program can use is a row that reads it; one it cannot is listed with the check’s own sentence', () => {
    const g = savedGroup(LIST)
    expect(g.key).toBe(SAVED_GROUP)
    expect(g.rows.map((r) => [r.name, r.label, r.insert, r.use || null, !!r.disabled])).toEqual([
      ['Slow average', "bar.use('Slow average')", "bar.use('Slow average')", 'Slow average', false],
      ["Bob's gap", "bar.use('Bob\\'s gap')", "bar.use('Bob\\'s gap')", "Bob's gap", false],
      ['RS rating', 'RS rating', '', null, true],
    ])
    expect(g.rows[0].detail).toBe('version 3')
    expect(g.rows[2].note).toBe(LIST[2].why)
    expect(g.about).toContain('uses: [ ]')
    expect(g.rows[0].note).toBe('Its main output on each bar, as the indicator is when you press Apply.')
  })
  it('one with several outputs says which a bare name reads, and how another is asked', () => {
    const [row] = savedGroup([{ def_id: 'u_p', name: "Bob's bands", version: 2, usable: true, why: null, output: 'mid', outputs: ['mid', 'upper', 'lower'] }]).rows
    expect(row.note).toBe("Its mid output on each bar, as the indicator is when you press Apply. Another output (upper, lower) is read by name: "
      + "uses: { mine: { indicator: 'Bob\\'s bands', output: 'upper' } }, then bar.use('mine').")
    // CONTROL: one output, or a list that names only the one read, says nothing more
    const [one] = savedGroup([{ def_id: 'u_q', name: 'One', version: 1, usable: true, why: null, output: 'value', outputs: ['value'] }]).rows
    expect(one.note).toBe('Its main output on each bar, as the indicator is when you press Apply.')
  })
  it('with none usable the group says so, and a search finds one by its name', () => {
    expect(savedGroup([LIST[2]]).about).toContain('You have none it can use yet')
    expect(savedGroup([]).rows).toEqual([])
    expect(savedGroup(null).rows).toEqual([])
    const found = searchReference([savedGroup(LIST)], 'slow')
    expect(found[0].rows.map((r) => r.name)).toEqual(['Slow average'])
  })
  it('⭐ THE CASE: pressing a row gives a program the sandbox takes, declared by that name (an apostrophe too)', () => {
    for (const row of savedGroup(LIST).rows.filter((r) => !r.disabled)) {
      const base = "indicator({ name: 'N', outputs: { v: { type: 'line' } }, compute(bar) { return { v: READ } } })"
      const edit = declareUse(base, row.use)
      const source = (base.slice(0, edit.at) + edit.insert + base.slice(edit.at)).replace('READ', row.insert)
      const r = runScript(Q, source, { bars: BARS, data: {} })
      expect(r.meta.uses.map((u) => [u.alias, u.name]), row.name).toEqual([[row.use, row.use]])
      // CONTROL: the same read NOT listed is the sandbox's error (so the listing is what made it run)
      expect(() => runScript(Q, base.replace('READ', row.insert), { bars: BARS, data: {} }), row.name).toThrow(/not declared in the indicator's uses list/)
    }
  })
})

describe('listing a saved indicator in uses', () => {
  it('goes at the end of a list: alone in an empty one, after a comma in one that holds names', () => {
    expect(declareUse('indicator({ uses: [], x })', 'A')).toEqual({ at: 19, insert: "'A'" })
    expect(declareUse("indicator({ uses: ['B'], x })", 'A')).toEqual({ at: 22, insert: ", 'A'" })
    expect(declareUse("indicator({ uses: ['B', ], x })", 'A').insert).toBe(" 'A'")
  })
  it('a map of shorter names gets one more entry, read by the indicator’s own name', () => {
    const src = "indicator({ uses: { fast: 'B' }, x })"
    const edit = declareUse(src, 'A')
    expect(src.slice(0, edit.at) + edit.insert + src.slice(edit.at)).toBe("indicator({ uses: { 'A': 'A', fast: 'B' }, x })")
  })
  it('a program that declares none gets the line at the top of its declaration', () => {
    const src = "indicator({\n  name: 'N',\n})"
    const edit = declareUse(src, 'A')
    expect(src.slice(0, edit.at) + edit.insert + src.slice(edit.at)).toBe("indicator({\n  uses: ['A'],\n  name: 'N',\n})")
  })
  it('⛔ nothing when it is already listed (either quote, list or map), or there is no declaration to add it to', () => {
    expect(declareUse("indicator({ uses: ['A'] })", 'A')).toBeNull()
    expect(declareUse('indicator({ uses: ["A"] })', 'A')).toBeNull()
    expect(declareUse("indicator({ uses: { 'A': 'A' } })", 'A')).toBeNull()
    expect(declareUse('const x = 1', 'A')).toBeNull()
    expect(declareUse("indicator({ uses: ['AB'] })", 'A')).not.toBeNull()
  })
})

// (2026-12-29) the names a program reads its saved indicators by, as its text stands (what bar.use( can be handed)
describe('the saved indicators a program declares', () => {
  it('reads the entries of uses: [ ], in order, each once', () => {
    expect(declaredUses("indicator({ uses: ['A', \"B b\", 'A'], x })")).toEqual(['A', 'B b'])
    expect(declaredUses('indicator({ uses: [], x })')).toEqual([])
    expect(declaredUses("indicator({ uses: ['It\\'s mine'] })")).toEqual(["It's mine"])
  })
  it('reads the keys of uses: { }, bare or quoted, and never the keys of an entry written as an object', () => {
    expect(declaredUses("indicator({ uses: { avg: 'Slow average', 'my gap': { indicator: 'Gap', output: 'signal' }, last: \"Z\" }, name: 'x' })"))
      .toEqual(['avg', 'my gap', 'last'])
    expect(declaredUses("indicator({ uses: { a: 'indicator: b', c: 'd' } })")).toEqual(['a', 'c'])       // a colon inside a value's text
  })
  it('agrees with the sandbox on every form the reference documents', () => {
    for (const source of [
      "indicator({ uses: ['One', 'Two'], outputs: { x: {} }, compute(bar) { return { x: 1 } } })",
      "indicator({ uses: { a: 'One', b: { indicator: 'Two', output: 'v' } }, outputs: { x: {} }, compute(bar) { return { x: 1 } } })",
    ]) {
      const meta = runScript(Q, source, { bars: [{ t: 1, o: 1, h: 1, l: 1, c: 1, v: 1 }], data: {} }).meta
      expect(declaredUses(source)).toEqual(meta.uses.map((u) => u.alias))
    }
  })
  it('a program that declares none, or text that is no program, has none', () => {
    expect(declaredUses("indicator({ name: 'x' })")).toEqual([])
    expect(declaredUses('')).toEqual([])
    expect(declaredUses(null)).toEqual([])
    expect(declaredUses('indicator({ uses: { a')).toEqual([])                    // half typed, no colon yet: not a key
    expect(declaredUses('indicator({ uses: { a: ')).toEqual(['a'])
  })
})

describe('the name a program gives itself', () => {
  it('is the name: of its declaration, whatever its quotes, and none when it gives none', () => {
    expect(declaredName("indicator({ name: 'Slow average', pane: 'own' })")).toBe('Slow average')
    expect(declaredName('indicator({\n  pane: "own",\n  name: "It\'s mine",\n})')).toBe("It's mine")
    expect(declaredName("indicator({ outputs: { x: { name: 'inner' } } })")).toBe('')          // an output's own, never the program's
    expect(declaredName("indicator({ pane: 'own' })")).toBe('')
    expect(declaredName("const name = 'x'")).toBe('')
    expect(declaredName(null)).toBe('')
  })
})
