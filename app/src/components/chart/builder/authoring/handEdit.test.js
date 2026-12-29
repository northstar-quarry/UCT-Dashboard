// app/src/components/chart/builder/authoring/handEdit.test.js
//
// A JavaScript indicator changed by hand, in the REAL sandbox (no stub): what is looked at while typing, what Apply
// leaves in the conversation, and what a program that does not run is told.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HAND_EDIT_SAID, QUICK_BARS, applyHandEdit, carrierOf, declarationNotes, declaredDataOf, quickCheckJs, readError, sameCopies, usedNote } from './handEdit'
import { forgetResolvedUses } from './usedIndicators.js'
import { RUNS_EDITED, checkJs, definitionFromScript } from './jsScriptAnswer'
import { currentScriptOf, scriptUndoEntry } from './workingScript'

function bars(n = 600) {
  const out = []
  const d = new Date('2023-01-02T00:00:00Z')
  for (let i = 0; i < n; i += 1) {
    const c = 50 + Math.sin(i / 9) * 5 + i * 0.01
    out.push({ time: d.toISOString().slice(0, 10), open: c - 0.2, high: c + 1, low: c - 1, close: c, volume: 1000 + i })
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
const CHART = { bars: bars(), ctx: { sym: 'AAPL', tf: 'D' } }
const program = (len, extra = '') => `indicator({
  name: 'Average line', pane: 'price', inputs: { len: { type: 'int', default: ${len}, min: 1, label: 'Length' } },
  data: [], symbols: [], timeframes: [],
  outputs: { avg: { type: 'line', label: 'Average', color: '#2962ff' } },
  compute(bar) {
    ${extra}
    return { avg: bar.ta.sma('close', bar.input.len) }
  },
})`
const PRIOR = { lane: 'js', source: program(20), name: 'Average line' }

describe('the data a program declares', () => {
  it('is its `data: [...]` list, in order, without repeats; none when it declares none', () => {
    expect(declaredDataOf("indicator({ data: ['a.b', \"c.d\", 'a.b'], outputs: {} })")).toEqual(['a.b', 'c.d'])
    expect(declaredDataOf('indicator({ data: [], outputs: {} })')).toEqual([])
    expect(declaredDataOf('indicator({ outputs: {} })')).toEqual([])
    expect(declaredDataOf(null)).toEqual([])
  })
})

describe('an error as the member reads it', () => {
  it('drops the guard’s code and keeps the line the sandbox named', () => {
    expect(readError('script:runtime: ReferenceError: nope is not defined, line 7')).toEqual({ message: 'ReferenceError: nope is not defined, line 7', line: 7 })
    expect(readError('script:deadline: the script ran out of time')).toEqual({ message: 'the script ran out of time', line: null })
    expect(readError('the program declares no outputs')).toEqual({ message: 'the program declares no outputs', line: null })
  })
})

describe('the look while typing', () => {
  it('a program that runs is ok; one that does not is told the sandbox’s words, with its line', async () => {
    expect(await quickCheckJs(program(10), CHART)).toEqual({ ok: true, notes: [] })
    const bad = await quickCheckJs(program(10, 'nope()'), CHART)
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/^script:runtime: ReferenceError/)
    expect(readError(bad.error).line).toBe(6)
  })
  it('a syntax error is a refusal, never a throw', async () => {
    const r = await quickCheckJs('indicator({ outputs: { a: { type: "line" } }, compute(bar) { return { a: 1 ', CHART)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/^script:syntax/)
  })
  it(`runs the chart’s newest ${QUICK_BARS} bars, where Apply’s check runs them all`, async () => {
    const counting = `indicator({ name: 'Count', outputs: { n: { type: 'line' } }, compute(bar) { if (bar.count !== ${QUICK_BARS}) throw new Error('saw ' + bar.count); return { n: 1 } } })`
    expect(await quickCheckJs(counting, CHART)).toEqual({ ok: true, notes: [] })
    const full = await checkJs(counting, CHART)
    expect(full.ok).toBe(false)
    expect(full.error).toContain('saw 600')
  })
})

describe('Apply', () => {
  it('a program that runs becomes the entry an answer leaves, with the definition the chart draws', async () => {
    const source = program(50)
    const out = await applyHandEdit(source, { chart: CHART, prior: PRIOR, priorDefinition: null })
    expect(out.ok).toBe(true)
    expect(out.changed).toBe(true)
    expect(out.entry).toMatchObject({ role: 'uct', kind: 'script-js', said: HAND_EDIT_SAID, handEdit: true, lines: [RUNS_EDITED] })
    expect(out.entry.jsScript).toEqual({ source, name: 'Average line', runs: true, definition: out.definition })
    expect(out.definition.compute).toMatchObject({ kind: 'script', source, data: [] })
    expect(out.definition.inputs).toEqual([{ key: 'len', label: 'Length', type: 'int', default: 50, min: 1 }])
    expect(out.definition.placement).toEqual({ target: 'price' })
    // the same definition the door's own path builds from that program
    const check = await checkJs(source, CHART)
    const same = definitionFromScript({ source, data: [], name: 'Average line', reply: '' }, check.meta, { id: out.definition.id })
    expect(out.definition).toEqual(same)
  })
  it('it is the working script from then on, and "undo" goes back to the one before', async () => {
    const before = { id: 0, role: 'uct', kind: 'script-js', said: 'Built.', lines: [], jsScript: { source: PRIOR.source, name: PRIOR.name, runs: true, definition: { id: 'u_a' } } }
    const out = await applyHandEdit(program(50), { chart: CHART, prior: PRIOR })
    const list = [before, { id: 1, ...out.entry }]
    expect(currentScriptOf(list)).toEqual({ lane: 'js', source: program(50), name: 'Average line' })
    const back = scriptUndoEntry(list)
    expect(back.jsScript.source).toBe(PRIOR.source)
    expect(back.wentBack).toBe(true)
  })
  it('the name is the program’s own when it changes it, and the description of the indicator is kept', async () => {
    const renamed = program(50).replace("'Average line'", "'Slow average'")
    const out = await applyHandEdit(renamed, { chart: CHART, prior: PRIOR, priorDefinition: { meta: { description: 'A 20-day average.' } } })
    expect(out.definition.meta.name).toBe('Slow average')
    expect(out.entry.jsScript.name).toBe('Slow average')
    expect(out.definition.meta.description).toBe('A 20-day average.')
  })
  it('the data it declares is what the definition is saved with', async () => {
    // (2026-12-28: a name the vocabulary holds. It was `uct.rs_rating`, a name no read has, and the test pinned the
    // defect: a definition saved with a read the chart drops and the server refuses. See the last block of this file.)
    const withData = program(50).replace('data: []', "data: ['SCR:RS_RATING_3M']")
    const out = await applyHandEdit(withData, { chart: CHART, prior: PRIOR })
    expect(out.ok).toBe(true)
    expect(out.definition.compute.data).toEqual(['SCR:RS_RATING_3M'])
  })
  it('⛔ a program that does not run is not applied: the sandbox’s error, and no entry', async () => {
    const out = await applyHandEdit(program(50, 'bar.ta.nosuch(3)'), { chart: CHART, prior: PRIOR })
    expect(out.ok).toBe(false)
    expect(out.error).toBe('script:runtime: TypeError: not a function, line 6')
    expect(out.entry).toBeUndefined()
    expect(out.definition).toBeUndefined()
  })
  it('⛔ a program with nothing drawn in a pane it names is refused by Apply as an answer is; the look while typing leaves that to Apply', async () => {
    const twoPanes = `indicator({ name: 'Two', pane: 'own', outputs: { a: { type: 'line' }, b: { type: 'value', pane: 'price' } }, compute(bar) { return { a: 1, b: 2 } } })`
    expect(await quickCheckJs(twoPanes, CHART)).toEqual({ ok: true, notes: [] })
    const out = await applyHandEdit(twoPanes, { chart: CHART, prior: PRIOR })
    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/^script:pane-empty: the price pane holds no drawn output/)
    expect(out.entry).toBeUndefined()
  })
  it('the same code changes nothing, and empty code is refused', async () => {
    expect(await applyHandEdit(PRIOR.source, { chart: CHART, prior: PRIOR })).toEqual({ ok: true, changed: false })
    expect((await applyHandEdit('   ', { chart: CHART, prior: PRIOR })).ok).toBe(false)
  })
  it('a script that took the formula’s place still stands in its place', async () => {
    const out = await applyHandEdit(program(50), { chart: CHART, prior: { ...PRIOR, replacesBench: true } })
    expect(out.entry.jsScript.replacesBench).toBe(true)
  })
})

describe('what runs but is not what was written', () => {
  const slips = `indicator({ name: 'Slips',
    inputs: { n: { type: 'integer', default: 3 }, len: { type: 'int', default: 5 } },
    outputs: { x: { type: 'histogramm' }, y: { type: 'line' } },
    compute(bar) { return { x: 1, y: 2 } } })`
  it('an unknown output type and a setting the panel cannot hold are each said, by the member’s own key', async () => {
    const r = await quickCheckJs(slips, CHART)
    expect(r.ok).toBe(true)
    expect(r.notes).toHaveLength(2)
    expect(r.notes[0]).toMatch(/^Output “x”: 'histogramm' is not an output type, so it is drawn as a plain line\. The types are line, /)
    expect(r.notes[1]).toMatch(/^Setting “n” will not appear in the settings panel: 'integer' is not a setting type\. The types are int, /)
  })
  it('a setting of a known type whose default the panel cannot hold is said as that', () => {
    expect(declarationNotes({ outputs: {}, inputs: { tint: { type: 'color', default: 'nope' } } }))
      .toEqual(["Setting “tint” will not appear in the settings panel: its default is not a value a 'color' setting can hold."])
  })
  it('what the sandbox itself refuses (a choice whose default is not an option) is an error, not a note', async () => {
    const r = await quickCheckJs(slips.replace("len: { type: 'int', default: 5 }", "kind: { type: 'choice', options: ['A', 'B'], default: 'C' }"), CHART)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/kind/)
  })
  it('⛔ the notes are true: the output IS drawn as a line and those settings ARE missing from the definition', async () => {
    const out = await applyHandEdit(slips, { chart: CHART, prior: PRIOR })
    expect(out.ok).toBe(true)
    expect(out.notes).toHaveLength(2)
    expect(out.definition.plots.find((p) => p.key === 'x').style).toBe('line')
    expect(out.definition.inputs.map((i) => i.key)).toEqual(['len'])
  })
  it('a program with nothing slipped has no notes', async () => {
    expect((await applyHandEdit(program(50), { chart: CHART, prior: PRIOR })).notes).toEqual([])
    expect(declarationNotes(null)).toEqual([])
  })
})

describe('where the working script stands', () => {
  const def = { id: 'u_a', meta: { name: 'Average line' } }
  it('an answer that ran: its definition; one that did not: none', () => {
    const ran = [{ role: 'uct', kind: 'script-js', jsScript: { source: PRIOR.source, name: PRIOR.name, runs: true, definition: def } }]
    expect(carrierOf(ran, PRIOR)).toEqual({ definition: def, runs: true })
    const failed = [{ role: 'uct', kind: 'script-js', jsScript: { source: PRIOR.source, name: PRIOR.name, runs: false } }]
    expect(carrierOf(failed, PRIOR)).toEqual({ definition: null, runs: false })
  })
  it('a saved indicator opened in the dock: the saved definition', () => {
    const opened = [{ role: 'uct', kind: 'opened', carried: { lane: 'js', source: PRIOR.source, name: PRIOR.name } }]
    expect(carrierOf(opened, PRIOR, def)).toEqual({ definition: def, runs: true })
  })
  it('the NEWEST entry holding that program decides; a Pine script and no script have none', () => {
    const list = [
      { role: 'uct', kind: 'script-js', jsScript: { source: PRIOR.source, name: PRIOR.name, runs: false } },
      { role: 'uct', kind: 'script-js', jsScript: { source: PRIOR.source, name: PRIOR.name, runs: true, definition: def } },
    ]
    expect(carrierOf(list, PRIOR).runs).toBe(true)
    expect(carrierOf(list, { lane: 'pine', source: PRIOR.source, name: '' })).toEqual({ definition: null, runs: false })
    expect(carrierOf(list, null)).toEqual({ definition: null, runs: false })
  })
})

// ⭐ (2026-12-28) A NAME IN `data: [ ]` THE VOCABULARY DOES NOT HOLD is refused by name before anything is drawn. ⚰️ It
// passed ("No errors"), was applied ("It is drawn on your chart now") and drew nothing: the chart drops such a name.
describe('a data read the vocabulary does not hold', () => {
  const reading = (id) => `indicator({
  name: 'Rating', pane: 'own', inputs: {}, data: ['${id}'], symbols: [], timeframes: [],
  outputs: { r: { type: 'line', label: 'Rating' } },
  compute(bar) { return { r: bar.data('${id}') } },
})`

  it('⭐ THE CASE: typing it is told by name, with the nearest names the vocabulary does hold', async () => {
    const r = await quickCheckJs(reading('SCR:RS_RATING'), CHART)
    expect(r.ok).toBe(false)
    const read = readError(r.error)
    expect(read.message).toContain('`SCR:RS_RATING` is not a UCT data read')
    expect(read.message).toContain('SCR:RS_RATING_1M, SCR:RS_RATING_3M, SCR:RS_RATING_6M, SCR:RS_RATING_9M')
    expect(read.line).toBe(null)
    expect(r.error.startsWith('script:data-unknown: ')).toBe(true)
  })

  it('applying it is refused the same way: nothing is built, nothing is said', async () => {
    const out = await applyHandEdit(reading('SCR:RS_RATING'), { chart: CHART, prior: PRIOR })
    expect(out.ok).toBe(false)
    expect(out.error).toContain('is not a UCT data read')
    expect(out.definition).toBeUndefined()
    expect(out.entry).toBeUndefined()
  })

  it('⛔ CONTROL: the name the vocabulary does hold runs, and its definition carries the read', async () => {
    expect((await quickCheckJs(reading('SCR:RS_RATING_3M'), CHART)).ok).toBe(true)
    const out = await applyHandEdit(reading('SCR:RS_RATING_3M'), { chart: CHART, prior: PRIOR })
    expect(out.ok).toBe(true)
    expect(out.definition.compute.data).toEqual(['SCR:RS_RATING_3M'])
  })

  it('the full check says it too (the one the assistant\'s programs go through)', async () => {
    const check = await checkJs(reading('NOPE:THING'), CHART)
    expect(check).toEqual({ ok: false, error: expect.stringContaining('script:data-unknown: `NOPE:THING` is not a UCT data read.') })
  })
})


// (2026-12-29) a program that uses a saved indicator: the copies the check resolved are stored, said, and refreshed
describe('a program that uses a saved indicator', () => {
  const TREE = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 3 }] }
  const pin = (version, hash) => ({ alias: 'avg', def_id: 'u_0123456789ab', version, output: 'value', name: 'Slow average', tree_hash: hash, tree: TREE })
  const USING = `indicator({
  name: 'Above my average', pane: 'own', uses: { avg: 'Slow average' },
  outputs: { gap: { type: 'line' } },
  compute(bar) { const a = bar.use('avg'); return { gap: a === null ? null : bar.close - a } },
})`
  const serve = (...answers) => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => answers[Math.min(f.mock.calls.length, answers.length) - 1] }))
    vi.stubGlobal('fetch', f)
    return f
  }
  afterEach(() => { vi.unstubAllGlobals(); forgetResolvedUses() })

  it('Apply stores the copies in the definition and says which version was copied', async () => {
    serve({ uses: [pin(3, 'sha256:a')], refused: [] })
    const done = await applyHandEdit(USING, { chart: CHART, prior: PRIOR })
    expect(done.ok).toBe(true)
    expect(done.definition.compute.uses).toEqual([pin(3, 'sha256:a')])
    expect(done.notes).toEqual([usedNote(pin(3, 'sha256:a'))])
    expect(done.notes[0]).toBe('Uses “Slow average” as it is now (version 3). A later change to it does not change this indicator; press Apply again to copy its newest version.')
  })

  it('the look while typing says it too, and a name that cannot be used is the error', async () => {
    serve({ uses: [pin(3, 'sha256:a')], refused: [] })
    expect((await quickCheckJs(USING, CHART)).notes).toEqual([usedNote(pin(3, 'sha256:a'))])
    forgetResolvedUses()
    serve({ uses: [], refused: [{ alias: 'avg', name: 'Slow average', sentence: "you have no saved indicator named 'Slow average' (you have no saved formula indicator yet)" }] })
    const refused = await applyHandEdit(USING, { chart: CHART, prior: PRIOR })
    expect(refused).toEqual({ ok: false, error: "script:uses: you have no saved indicator named 'Slow average' (you have no saved formula indicator yet)" })
    expect(readError(refused.error).message).toBe("you have no saved indicator named 'Slow average' (you have no saved formula indicator yet)")
  })

  it('⭐ the same code applied again is a change when the saved indicator has moved on, and none when it has not', async () => {
    serve({ uses: [pin(3, 'sha256:a')], refused: [] })
    const first = await applyHandEdit(USING, { chart: CHART, prior: PRIOR })
    const prior = { lane: 'js', source: USING, name: 'Above my average' }
    forgetResolvedUses()
    serve({ uses: [pin(3, 'sha256:a')], refused: [] })
    expect(await applyHandEdit(USING, { chart: CHART, prior, priorDefinition: first.definition })).toEqual({ ok: true, changed: false })
    forgetResolvedUses()
    serve({ uses: [pin(4, 'sha256:b')], refused: [] })                       // the member edited Slow average's maths
    const again = await applyHandEdit(USING, { chart: CHART, prior, priorDefinition: first.definition })
    expect(again.changed).toBe(true)
    expect(again.definition.compute.uses[0]).toMatchObject({ version: 4, tree_hash: 'sha256:b' })
  })

  it('CONTROL: the same code with no uses asks nothing and changes nothing', async () => {
    const f = serve({ uses: [], refused: [] })
    expect(await applyHandEdit(PRIOR.source, { chart: CHART, prior: PRIOR })).toEqual({ ok: true, changed: false })
    expect(f).not.toHaveBeenCalled()
  })

  it('sameCopies compares by name and maths, never by version or label', () => {
    const def = { compute: { kind: 'script', uses: [pin(3, 'sha256:a')] } }
    expect(sameCopies([pin(9, 'sha256:a')], def)).toBe(true)
    expect(sameCopies([pin(3, 'sha256:b')], def)).toBe(false)
    expect(sameCopies([], def)).toBe(false)
    expect(sameCopies(undefined, { compute: { kind: 'script' } })).toBe(true)
    expect(sameCopies([{ ...pin(3, 'sha256:a'), alias: 'other' }], def)).toBe(false)
  })
})
