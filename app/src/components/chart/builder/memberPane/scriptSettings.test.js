// ⭐⭐ (2027-01-01) EVERY SETTING A SCRIPT DECLARES IS A SETTING, also where the formulas could not carry it
// (`engine/scriptSettings.js`, `scriptSettingsFor.js`, `engine/ordinaryForm.js::withSettingsForms`). Each moved setting is
// held to the same script WRITTEN OUT here at that value, never to the writer's own text.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import * as registry from '../../engine/nativeRegistry'
import { memberPaneDefinition } from './memberPaneDefinition'
import { registerOrdinaryFormBuilder, registerScriptReader, rememberScript, withInputDefault, withSettingsForms, memberDefIdOf } from '../../engine/ordinaryForm'
import { createBinder } from '../../engine/binder'
import { createFakeChart } from '../../engine/__tests__/fakeChart'
import { applyPatch } from '../authoring/applyPatch'
import { resolveInputs, treeScalars } from '../../engine/knobInputs'
import { columnErrors } from '../../engine/astColumns'
import { stripParamInputs } from '../../engine/paramInputs'
import { SCRIPT_SETTING_GUARD } from '../../engine/scriptSettings'

const SRC = ({ weekly = 'false', len = 12, tone = '"Green"', steps = 5, shade = 'true' } = {}) => `//@version=5
indicator("Two speeds", overlay=true)
len = input.int(${len}, "Length", minval=1, group="Lengths")
weekly = input.bool(${weekly}, "Read the week", group="Price")
tone = input.string(${tone}, "Line colour", options=["Green", "Red"], group="Look")
steps = input.int(${steps}, "Signal length", minval=1, maxval=9, group="Lengths")
shade = input.bool(${shade}, "Shade when rising", group="Look")
unused = input.bool(false, "Nothing reads this")
col(s) => s == "Green" ? color.green : color.red
top = request.security(syminfo.tickerid, weekly ? "W" : timeframe.period, ta.highest(high, 4))
v = ta.sma(close, len)
up = v > ta.ema(v, steps)
plot(top, "Top")
plot(v, "Plain", color = up ? col(tone) : color.gray)
bgcolor(shade ? (up ? color.new(color.green, 88) : color.new(color.red, 90)) : na)
`
const BARS = Array.from({ length: 260 }, (_, i) => { const c = 100 + 9 * Math.sin(i / 8) + i * 0.04 + (i % 7) * 0.3; return { t: 1_640_000_000 + i * 86_400, o: c - 0.4, h: c + 1 + (i % 5) * 0.4, l: c - 1 - (i % 4) * 0.2, c, v: 1e6 } })
const ID = 'u_pane_scriptset01'
const build = (source) => memberPaneDefinition({ source, id: ID, name: 'Two speeds' })
const installed = (source) => { const r = build(source); expect(r.ok).toBe(true); return registry.validateUserDefinitions([r.definition]).defs[0] }
const tail = (def, inputs, reg = registry) => { const c = reg.computeFor(def, BARS, inputs, { tf: 'D' }); return def.plots.filter((p) => !p.hidden).map((p) => Array.from(c[p.key] || []).slice(-120).map((v) => (Number.isFinite(v) ? Number(v.toPrecision(10)) : null))) }
const pageOf = (def) => ({ ...registry, getDefinition: (id) => (id === def.id ? def : undefined) })
const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0)) }
/** what the chart draws for this instance, once its script has been read again */
async function drawn(def, inputs) {
  const ask = () => withSettingsForms({ registry: pageOf(def), instances: [{ instanceId: 'i1', defId: def.id, inputs }] })
  for (let seen = -1; seen !== landed;) { seen = landed; ask(); await settle() }        // a chart asks again when something lands
  const got = ask()
  const d = got.registry.getDefinition(got.instances[0].defId)
  return { got, def: d, cols: tail(d, got.instances[0].inputs, got.registry) }
}

let landed = 0
beforeEach(() => { landed = 0; registerOrdinaryFormBuilder(async (source) => build(source), () => { landed += 1 }); registerScriptReader(async () => null) })
afterEach(() => { registerOrdinaryFormBuilder(null); registerScriptReader(null) })

describe('the settings the formulas could not carry are declared', () => {
  const def = installed(SRC())
  it('CONTROL: this script has some', () => { expect(def.inputs.filter((i) => i.fromScript).map((i) => i.key)).toEqual(['weekly', 'tone', 'steps']) })
  const keys = def.inputs.map((i) => i.key)
  it('a menu, a switch and a count the formula is built by, each with its own type, name and choices', () => {
    const by = Object.fromEntries(def.inputs.filter((i) => i.fromScript).map((i) => [i.key, i]))
    expect(by.steps).toMatchObject({ type: 'int', default: 5, min: 1, max: 9, label: 'Signal length' })
    expect(by.tone).toMatchObject({ type: 'enum', default: 'Green', label: 'Line colour' })
    for (const k of ['weekly', 'tone', 'steps', 'shade']) expect(keys.includes(k) || Object.values(def.compute.paramManifest || {}).some((e) => e.sourceName === k), k).toBe(true)
  })
  it('⛔ one nothing reads is not, and none is ever declared twice', () => {
    expect(keys).not.toContain('unused')
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('⛔ none is written back with the document', () => {
    expect(stripParamInputs(def).inputs.some((i) => i.fromScript)).toBe(false)
    expect(stripParamInputs(def).meta.scriptSettings.settings.length).toBeGreaterThan(0)
  })
})

describe('⛔ no formula sees them: the chart without the list and with it are the same', () => {
  it('a setting named like a function of the language (`exp`) stops nothing', () => {
    const source = SRC().replace(/weekly/g, 'exp')
    const d = build(source).definition
    expect(d.meta.scriptSettings.settings.map((x) => x.key)).toContain('exp')
    const plain = { ...d, meta: { ...d.meta } }
    delete plain.meta.scriptSettings
    const draw = (def) => registry.computeFor(registry.validateUserDefinitions([def]).defs[0], BARS, {}, { tf: 'D' })
    const withIt = draw(d), without = draw(plain)
    expect(columnErrors(withIt)).toEqual(columnErrors(without))
    expect(Object.keys(without).length).toBeGreaterThan(1)
    for (const k of Object.keys(without)) expect(Array.from(withIt[k]), k).toEqual(Array.from(without[k]))
  })
  it('a real script whose hidden colour reads its average\'s type by name is drawn as before', () => {
    const r = build(fs.readFileSync('../corpus/committed/btc-charlie-trader-xo-macro-trend-scanner__1f1c092d6a.pine', 'utf8'))
    expect(r.ok, r.reason).toBe(true)
    expect(r.definition.meta.scriptSettings.settings.map((x) => x.key)).toContain('maTypeChoice')
    const def = registry.validateUserDefinitions([r.definition]).defs[0]
    expect(treeScalars(def, resolveInputs(def, { maTypeChoice: 'SMA', maLen: 50 }))).not.toMatchObject({ maTypeChoice: expect.anything() })
    expect(Object.keys(treeScalars(def, resolveInputs(def, { maLen: 50 })))).not.toContain('maLen')
  })
})

describe('⛔ a copy that is no longer its script offers none', () => {
  const raw = build(SRC()).definition
  const offered = (d) => registry.validateUserDefinitions([d]).defs[0].inputs.filter((i) => i.fromScript).length
  it('edited by hand and saved (the save door marks it)', () => {
    expect(offered(raw)).toBeGreaterThan(0)
    expect(offered({ ...raw, meta: { ...raw.meta, scriptEdited: true } })).toBe(0)
  })
  it('changed in a conversation', () => {
    const r = applyPatch(raw, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'rename_definition', name: 'Mine' }] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.ok, JSON.stringify(r.errors)).toBe(true)
    expect(r.definition.meta.scriptSettings).toBeUndefined()
    expect(raw.meta.scriptSettings).toBeTruthy()
  })
})

describe('moving one draws the script at that value', () => {
  const def = installed(SRC())
  const at = (o) => tail(installed(SRC(o)), {})
  const moved = { steps: [8, { steps: 8 }], weekly: [true, { weekly: 'true' }], tone: ['Red', { tone: '"Red"' }], shade: [false, { shade: 'false' }] }
  it.each(Object.entries(moved).filter(([k]) => def.inputs.some((i) => i.fromScript === k)))('%s', async (key, [value, written]) => {
    rememberScript(SRC())
    const { cols, def: d } = await drawn(def, { [key]: value })
    expect(cols).toEqual(at(written))
    const truth = installed(SRC(written))
    expect(d.paints).toEqual(truth.paints)
    expect(d.plots.map((p) => [p.key, p.color, p.colorUp, p.colorDown, p.paint, p.colorInput])).toEqual(truth.plots.map((p) => [p.key, p.color, p.colorUp, p.colorDown, p.paint, p.colorInput]))
  })
  it('CONTROL: the switch that picks the bars changes the line', () => {
    expect(at({ weekly: 'true' })).not.toEqual(at())
  })
  it('with a length the formulas carry moved as well, both hold', async () => {
    rememberScript(SRC())
    const len = def.inputs.find((i) => i.fromParam && i.label === 'Length')
    const { cols, got } = await drawn(def, { weekly: true, [len.key]: 30 })
    expect(cols).toEqual(at({ weekly: 'true', len: 30 }))
    expect(got.instances[0].inputs).toEqual({})
  })
  it('the stored script is read from the document\'s own row, once, and only as the script it was made from', async () => {
    const asked = []
    registerScriptReader(async (id) => { asked.push(id); return SRC() })
    expect((await drawn(def, { weekly: true })).cols).toEqual(at({ weekly: 'true' }))
    expect(asked).toEqual([ID])
  })
})

describe('what the chart does meanwhile, and when it cannot', () => {
  const def = installed(SRC())
  it('⛔ nothing moved: the same ask, untouched, and nothing is built', () => {
    const ask = { registry: pageOf(def), instances: [{ instanceId: 'i1', defId: def.id, inputs: { steps: 5, color: '#ffffff' } }] }
    expect(withSettingsForms(ask)).toBe(ask)
    expect(landed).toBe(0)
  })
  it('nothing is drawn at the author\'s value while the first is read; after that the last drawing stands until the next lands', async () => {
    rememberScript(SRC())
    const ask = (inputs) => { const a = withSettingsForms({ registry: pageOf(def), instances: [{ instanceId: 'wait1', defId: def.id, inputs }] }); return tail(a.registry.getDefinition(a.instances[0].defId), a.instances[0].inputs, a.registry) }
    expect(ask({ weekly: true }).flat()).toEqual([])
    await settle()
    const first = ask({ weekly: true })
    expect(first.flat().length).toBeGreaterThan(0)
    expect(ask({ weekly: true, steps: 4 })).toEqual(first)
    await settle()
    expect(ask({ weekly: true, steps: 4 })).toEqual(tail(installed(SRC({ weekly: 'true', steps: 4 })), {}))
  })
  it.each([['no script is held', async () => null], ['the row holds another script', async () => SRC({ len: 13 })]])('⛔ %s: refused by name on every line', async (_n, read) => {
    registerScriptReader(read)
    const inst = { steps: 8 }
    const ask = () => withSettingsForms({ registry: pageOf(def), instances: [{ instanceId: 'no1', defId: def.id, inputs: inst }] })
    ask(); await settle()
    const got = ask(); const d = got.registry.getDefinition(got.instances[0].defId)
    const why = columnErrors(got.registry.computeFor(d, BARS, {}, { tf: 'D' }))
    expect(Object.values(why).map((e) => e.guard)).toEqual(Object.values(why).map(() => SCRIPT_SETTING_GUARD))
    expect(Object.values(why)[0].message).toMatch(/^Signal length cannot be changed here/)
  })
  it('a value the setting does not take is not one it was moved to', () => {
    const ask = { registry: pageOf(def), instances: [{ instanceId: 'i1', defId: def.id, inputs: { steps: 90, tone: 'Blue' } }] }
    expect(withSettingsForms(ask)).toBe(ask)
  })
  it('the member\'s own id is read back from a pass\'s', () => {
    expect([memberDefIdOf(`${ID}~4`), memberDefIdOf(ID)]).toEqual([ID, ID])
  })
})

describe('on the chart', () => {
  const def = installed(SRC())
  const chart = () => {
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const sync = (inputs) => binder.sync({ enabled: true, registry: pageOf(def), bars: BARS, tf: 'D', sym: 'AAPL', adjustTime: (t) => t, plan: { fresh: true },
      instances: [{ instanceId: 'c1', defId: def.id, inputs }], resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: null }) })
    const line = (label) => {
      const key = def.plots.find((p) => p.label === label).key
      const b = binder.bindings().find((x) => x.key === `c1::${key}`)
      const set = b && fake.calls.filter((c) => c.id === b.series.__id && c.method === 'setData').pop()
      return { defId: b && b.defId, values: set ? set.args[0].slice(-100).map((d) => (Number.isFinite(d.value) ? Number(d.value.toPrecision(9)) : null)) : null }
    }
    return { sync, line }
  }
  const lineAt = async (inputs) => { const c = chart(); for (let seen = -1; seen !== landed;) { seen = landed; c.sync(inputs); await settle() } c.sync(inputs); return { ...c.line('Top'), c } }
  it('⭐ the line a member sees moves with the switch, back again with it, and the chart still knows the indicator by its own id', async () => {
    rememberScript(SRC())
    const weekly = tail(installed(SRC({ weekly: 'true' })), {})[0].slice(-100).map((v) => (v === null ? null : Number(v.toPrecision(9))))
    const own = await lineAt({})
    const moved = await lineAt({ weekly: true })
    expect(moved.values).toEqual(weekly)
    expect(own.values).not.toEqual(weekly)
    expect(moved.defId).toBe(def.id)
    moved.c.sync({ weekly: false })
    expect(moved.c.line('Top').values).toEqual(own.values)
  })
  it('a script that could not be read is asked for again, and then draws', async () => {
    vi.useFakeTimers()
    try {
      const one = installed(SRC({ len: 17 }))
      let tries = 0
      registerScriptReader(async () => { tries += 1; if (tries === 1) throw new Error('offline'); return SRC({ len: 17 }) })
      const ask = () => withSettingsForms({ registry: pageOf(one), instances: [{ instanceId: 'r1', defId: one.id, inputs: { weekly: true } }] })
      const guards = () => { const g = ask(); const d = g.registry.getDefinition(g.instances[0].defId); return Object.values(columnErrors(g.registry.computeFor(d, BARS, {}, { tf: 'D' })) || {}).map((e) => e.guard) }
      ask(); await vi.advanceTimersByTimeAsync(5)
      expect(guards()).toContain(SCRIPT_SETTING_GUARD)
      await vi.advanceTimersByTimeAsync(20_000)
      ask(); await vi.advanceTimersByTimeAsync(5); ask(); await vi.advanceTimersByTimeAsync(5)
      expect(guards()).not.toContain(SCRIPT_SETTING_GUARD)
      expect(tries).toBe(2)
    } finally { vi.useRealTimers() }
  })
})

describe('the writer', () => {
  it.each([
    ['two on a line', 'fast = input(12, minval=1), slow = input(26, minval=1)\nplot(fast)', ['slow', 26, 30], 'fast = input(12, minval=1), slow = input(30, minval=1)\nplot(fast)'],
    ['the default after the title', 'tf = input(title="Use (this), or that", type=resolution, defval="60")', ['tf', '60', '240'], 'tf = input(title="Use (this), or that", type=resolution, defval="240")'],
    ['a price', 'src = input(close, "Source")', ['src', 'close', 'hl2'], 'src = input(hl2, "Source")'],
    ['a switch kept as a number', 'on = input(true, "Show")', ['on', 1, 0], 'on = input(false, "Show")'],
  ])('%s', (_n, text, [key, was, now], want) => { expect(withInputDefault(text, key, was, now)).toBe(want) })
  it.each([
    ['the value is not the one expected', 'len = input(14)', ['len', 20, 30]],
    ['a worked-out default', 'len = input(7 * 2)', ['len', 14, 30]],
    ['declared twice', 'len = input(14)\nlen = input(14)', ['len', 14, 30]],
    ['an argument of that name', 'x = f(1, len = input(14))', ['len', 14, 30]],
  ])('⛔ %s: nothing is written', (_n, text, [key, was, now]) => { expect(withInputDefault(text, key, was, now)).toBe(null) })
})
