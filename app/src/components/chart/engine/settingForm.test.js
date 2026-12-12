// ⭐⭐ (2026-12-12) every input a Pine script declares is a setting: at the defaults nothing changes; a changed one draws what the script
// with that value typed in draws; one that cannot be applied is refused by name.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import * as registry from './nativeRegistry'
import { columnErrors as columnErrorsOf } from './astColumns'
import { registerOrdinaryFormBuilder } from './ordinaryForm'
import { OWNER_ONLY, formForSettings, registerScriptReader, registryForSettings, withInputValue, withScriptInputs, withScriptLock } from './settingForm'
import { fieldsForInstance } from '../indicatorRegistry'
import { stripParamInputs } from './paramInputs'

const SCRIPT = `//@version=6
indicator("Slope", overlay=true)
len = input.int(10, "Average length", minval=1)
back = input.int(5, "Bars back", minval=1, maxval=50, tooltip="How far back to compare", group="Slope")
src = input.source(close, "Source")
a = ta.sma(src, len)
plot(a, "Average")
plot(a > a[back] ? low : na, "Rising")
`
const BARS = Array.from({ length: 260 }, (_, i) => { const c = 100 + 12 * Math.sin(i / 9) + i / 20; return { t: 1700000000 + i * 86400, o: c - 0.4, h: c + 1.1, l: c - 1.3, c, v: 1e6 + i } })
const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve() }
const install = (source, id = 'u_00000000set1') => {
  const b = memberPaneDefinition({ source, id }); expect(b.ok, b.reason).toBe(true)
  return registry.installUserDefinitions([b.definition]).installed[0]
}
const columns = (def, inputs) => registry.computeFor(def, BARS, inputs, {})
const values = (cols) => Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, Array.from(v, (x) => (Number.isFinite(x) ? +x.toFixed(8) : null))]))

beforeEach(() => {
  registerOrdinaryFormBuilder(async (source) => memberPaneDefinition({ source, id: 'u_form' }), () => {})
  registerScriptReader(async () => SCRIPT, () => {})
})
afterEach(() => { registerOrdinaryFormBuilder(null); registerScriptReader(null); registry.uninstallUserDefinition('u_00000000set1'); registry.uninstallUserDefinition('u_00000000set2') })

describe('every declared input is a setting', () => {
  it('the look-back and the source are offered beside the length, with the author\'s words and limits', () => {
    const byLabel = Object.fromEntries(install(SCRIPT).inputs.map((i) => [i.label, i]))
    expect(Object.keys(byLabel)).toEqual(expect.arrayContaining(['Average length', 'Bars back', 'Source']))
    expect(byLabel['Bars back']).toMatchObject({ key: 'script_back', name: 'back', type: 'int', default: 5, min: 1, max: 50, fromSource: 'script_back' })
    expect(byLabel.Source.default).toBe('close')
  })
  it('is declared on load only: a save takes it off, and the record stays', () => {
    const def = install(SCRIPT)
    const saved = stripParamInputs(def)
    expect(saved.inputs.some((i) => i.fromSource)).toBe(false)
    expect(saved.meta.scriptInputs.map((s) => s.key)).toEqual(['script_back', 'script_src'])
    expect(withScriptInputs(withScriptInputs(saved)).inputs.filter((i) => i.key === 'script_back')).toHaveLength(1)
  })
  it('at the defaults no script is read and the saved document itself computes', () => {
    registerScriptReader(() => { throw new Error('read') }, () => {})
    const def = install(SCRIPT)
    expect(formForSettings(def, {})).toBeNull()
    expect(formForSettings(def, { script_back: 5, script_src: 'close' })).toBeNull()
  })
})

describe("the script's own order", () => {
  it('a length the formulas hold, a level, a folded one and one written inside a call stand as the script declares them', () => {
    const def = install('//@version=6\nindicator("Order")\nback = input.int(3, "Bars back")\nlen = input.int(14, "Length")\nlvl = input.float(50, "Level")\nsrc = input.source(close, "Source")\nr = ta.rsi(src, len)\nplot(r - r[back], "Change")\nplot(ta.sma(r, input.int(5, "Smooth")), "Slow")\nhline(lvl, "Level line")\n')
    const own = def.inputs.map((i) => i.label).filter((l) => ['Bars back', 'Length', 'Level', 'Source', 'Smooth'].includes(l))
    expect(own).toEqual(['Bars back', 'Length', 'Level', 'Source', 'Smooth'])
    expect(fieldsForInstance(def, null).inputs.map((f) => f.label).filter((l) => own.includes(l))).toEqual(own.filter((l) => l !== 'Level'))
  })
})

describe('a script variable named like a word of the formula language', () => {
  it('does not refuse the indicator', () => {
    const def = install('//@version=6\nindicator("X", overlay=true)\nln = input.int(5, "Bars back")\nplot(close[ln], "Then")\n')
    expect(def.inputs.map((i) => i.label)).toContain('Bars back')
    expect(Object.values(values(columns(def, {})))[0].filter((x) => x !== null).length).toBeGreaterThan(200)
  })
})

describe('a changed setting', () => {
  it.each([['script_back', 12], ['script_src', 'hl2']])('%s: draws what the script with that value typed in draws', async (key, value) => {
    const def = install(SCRIPT); const spec = def.meta.scriptInputs.find((s) => s.key === key)
    const before = values(columns(def, {}))
    expect(formForSettings(def, { [key]: value })).toEqual({ pending: true })
    await settle(); formForSettings(def, { [key]: value }); await settle()
    const got = values(columns(def, { [key]: value }))
    const typed = install(withInputValue(SCRIPT, spec, value), 'u_00000000set2')
    expect(got).toEqual(values(columns(typed, {})))
    expect(got).not.toEqual(before)
    // and the chart's own registry draws the instance from that document, under the saved id
    const drawn = registryForSettings(registry).definitionFor({ defId: def.id, inputs: { [key]: value } })
    expect(drawn.id).toBe(def.id)
    expect(drawn).not.toBe(def)
  })
  it('works together with a length the formulas do hold', async () => {
    const def = install(SCRIPT); const len = def.inputs.find((i) => i.label === 'Average length').key
    const want = { script_back: 12, [len]: 20 }
    columns(def, want); await settle(); columns(def, want); await settle()
    const typed = install(SCRIPT.replace('input.int(10,', 'input.int(20,').replace('input.int(5,', 'input.int(12,'), 'u_00000000set2')
    expect(values(columns(def, want))).toEqual(values(columns(typed, {})))
  })
})

describe('an input written inside another call', () => {
  const INLINE = '//@version=6\nindicator("RSI 14")\nplot(ta.rsi(close, input.int(14, "Length", minval=2)), "RSI")\nplot(ta.sma(close, input.int(5, title="Smooth")), "S", display=display.none)\n'
  it('is a setting under its title, and a changed one draws what typing it in draws', async () => {
    registerScriptReader(async () => INLINE, () => {})
    const def = install(INLINE)
    const len = def.inputs.find((i) => i.label === 'Length')
    expect(len).toMatchObject({ type: 'int', default: 14, min: 2 })
    expect(def.inputs.filter((i) => i.label === 'Length')).toHaveLength(1)
    const want = { [len.key]: 21 }
    columns(def, want); await settle(); columns(def, want); await settle()
    expect(values(columns(def, want))).toEqual(values(columns(install(INLINE.replace('input.int(14', 'input.int(21'), 'u_00000000set2'), {})))
  })
  it('CONTROL: one with no title has no word to show, and is left alone', () => {
    const def = install('//@version=6\nindicator("X")\nplot(ta.rsi(close, input.int(14)), "RSI")\n')
    expect((def.meta.scriptInputs || [])).toEqual([])
  })
})

describe("Pine v4's habits", () => {
  const V4 = '//@version=4\nstudy("Old", overlay=true)\nsrc = input(hl2, title="Source")\non = input(title="Smooth it ?", type=input.bool, defval=true)\nback = input(title="Bars back", type=input.integer, defval=4, minval=1)\nplot(on ? sma(src, 5)[back] : src, "Line")\n'
  it('a default written last, and a source with no type, are settings, and a changed one draws what typing it in draws', async () => {
    registerScriptReader(async () => V4, () => {})
    const def = install(V4)
    const by = Object.fromEntries(def.inputs.map((i) => [i.label, i]))
    expect(by.Source).toMatchObject({ type: 'enum', default: 'hl2' })
    expect(by['Bars back']).toMatchObject({ default: 4, min: 1 })
    for (const [label, value, was, now] of [['Source', 'close', 'input(hl2', 'input(close'], ['Bars back', 7, 'defval=4', 'defval=7']]) {
      const want = { [by[label].key]: value }
      columns(def, want); await settle(); columns(def, want); await settle()
      expect(values(columns(def, want)), label).toEqual(values(columns(install(V4.replace(was, now), 'u_00000000set2'), {})))
    }
  })
})

describe('colours', () => {
  const COLOURS = `//@version=6
indicator("Tint", overlay=true)
up = input.color(color.green, "Up colour")
dn = input.color(#FF0000, "Down colour")
one = input.color(color.blue, "Average colour")
a = ta.sma(close, 20)
plot(a, "Average", color=one)
plot(close, "Close", color = close > a ? up : dn)
`
  it('one a rule reads is a setting; one line\'s own colour is that line\'s, not a second setting', () => {
    const def = install(COLOURS)
    expect(def.meta.scriptInputs.map((s) => [s.name, s.type])).toEqual([['up', 'color'], ['dn', 'color']])
  })
  it('a changed one is drawn in the rule, with the values untouched', async () => {
    registerScriptReader(async () => COLOURS, () => {})
    const def = install(COLOURS); const want = { script_up: '#112233' }
    const before = values(columns(def, {}))
    formForSettings(def, want); await settle(); formForSettings(def, want); await settle()
    const form = formForSettings(def, want).def
    expect(JSON.stringify(form)).toMatch(/112233/i)
    expect(JSON.stringify(def.compute) + JSON.stringify(def.plots)).not.toMatch(/112233/)
    const same = values(columns(def, want))
    for (const p of def.plots.filter((x) => !x.hidden)) expect(same[p.key]).toEqual(before[p.key])
  })
})

describe('a copy shared with the member', () => {
  it('its script settings stand locked with the reason, and the mark is never saved', () => {
    const b = memberPaneDefinition({ source: SCRIPT, id: 'u_00000000set1' })
    const def = registry.installUserDefinitions([withScriptLock(b.definition, false)]).installed[0]
    const mine = fieldsForInstance(def, null).inputs.filter((f) => String(f.key).startsWith('script_'))
    expect(mine.map((f) => f.disabled)).toEqual([OWNER_ONLY, OWNER_ONLY])
    expect(JSON.stringify(stripParamInputs(def))).not.toMatch(/scriptInputsLocked|Only the indicator/)
  })
  it('CONTROL: the member\'s own, or a row that does not say, is open', () => {
    const { definition } = memberPaneDefinition({ source: SCRIPT, id: 'u_00000000set1' })
    expect(withScriptLock(definition, true)).toBe(definition)
    expect(withScriptLock(definition, undefined)).toBe(definition)
  })
})

describe('a value that cannot be applied is refused by name, never drawn as the old one', () => {
  const said = (cols) => Object.values(columnErrorsOf(cols) || {}).map((e) => e.message)
  it('outside the author\'s limits', () => {
    expect(said(columns(install(SCRIPT), { script_back: 900 }))[0]).toContain('Bars back must be at most 50')
  })
  it('on a copy whose script this member cannot read', async () => {
    registerScriptReader(async () => null, () => {})
    const def = install(SCRIPT)
    columns(def, { script_back: 12 }); await settle()
    expect(said(columns(def, { script_back: 12 }))[0]).toMatch(/only the indicator’s owner can change/)
  })
  it('when the script does not build with it', async () => {
    registerOrdinaryFormBuilder(async () => ({ ok: false }), () => {})
    const def = install(SCRIPT)
    columns(def, { script_back: 12 }); await settle(); columns(def, { script_back: 12 }); await settle()
    expect(said(columns(def, { script_back: 12 }))[0]).toContain('can’t be drawn with Bars back at 12')
  })
})
