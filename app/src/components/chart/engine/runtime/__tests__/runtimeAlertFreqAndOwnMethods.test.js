// ⭐ (2026-12-13) TWO GENERAL GAPS IN THE PER-BAR LANE, each found on a community script the vendor harness holds.
//
// 1. TradingView's alert template maps a settings choice to an `alert.freq_*` constant (`switch freqInput  "All" =>
//    alert.freq_all …`) and hands it to `alert()`. Each arm took the columnar route and refused `pine:builtin`
//    (trend-lines-supports-and-resistances). The frequencies are text constants this lane serves by name.
// 2. A script's own `method draw_box(…)` called on a receiver whose type this lane cannot read was refused as "possibly
//    a built-in member of this receiver" (zero-lag-ma-trend-levels). No Pine type has a built-in member of that name
//    (the closed reference inventory, `supportLoop/pineBuiltins.json`), so the script's method is what Pine runs.
//    A name that IS a built-in member (`get`, `size`, `delete`, …) keeps the refusal.
import { describe, it, expect } from 'vitest'
import { probeRuntimeProgram } from '../runtimeColumns.js'
import { ANY_BUILTIN_MEMBER_NAMES, runtimeEnumValue } from '../../ast/pineRuntimeFrontend.js'

const FREQ = `//@version=6
indicator("Alert frequency setting", overlay=true)
mode = input.string("Once Per Bar", "Alert frequency", options=["Once Per Bar", "Once Per Bar Close", "All"])
freq = switch mode
    "Once Per Bar" => alert.freq_once_per_bar
    "Once Per Bar Close" => alert.freq_once_per_bar_close
    "All" => alert.freq_all
    => alert.freq_once_per_bar
var float x = na
x := close > open ? close : nz(x)
plot(x)
if ta.crossover(close, x)
    alert("cross", freq)
`

const ownMethod = (name) => `//@version=6
indicator("Own method on a value of unknown type", overlay=true)
method ${name}(float src, int len) =>
    ta.sma(src, len)
f(x) => x
plot(f(close).${name}(10))
`

describe("the per-bar lane serves the alert template and a script's own method names", () => {
  it('⭐ an alert frequency picked by a setting builds', () => {
    const r = probeRuntimeProgram(FREQ)
    expect(r.refusal || null).toBe(null)
    expect(r.ok).toBe(true)
  })

  it('the alert frequencies are text constants, served under their own names; a drawing enum is unchanged', () => {
    expect(runtimeEnumValue('alert.freq_all')).toBe('alert.freq_all')
    expect(runtimeEnumValue('alert.freq_once_per_bar_close')).toBe('alert.freq_once_per_bar_close')
    expect(runtimeEnumValue('alert.freq_sometimes')).toBe(undefined)
    expect(runtimeEnumValue('extend.right')).not.toBe(undefined)
  })

  it('the built-in member names come from the reference inventory', () => {
    for (const n of ['get', 'size', 'push', 'delete', 'set_xy1', 'put', 'keys', 'add_row', 'copy']) expect(ANY_BUILTIN_MEMBER_NAMES.has(n), n).toBe(true)
    for (const n of ['draw_box', 'med', 'smooth']) expect(ANY_BUILTIN_MEMBER_NAMES.has(n), n).toBe(false)
  })

  it('⭐ a method named nothing built in runs on a receiver whose type is not read here', () => {
    const r = probeRuntimeProgram(ownMethod('smooth'))
    expect(r.refusal || null).toBe(null)
  })

  it('CONTROL: a method named like a built-in member keeps the refusal on that receiver (the probe can say no)', () => {
    const r = probeRuntimeProgram(ownMethod('get'))
    expect(r.ok).toBe(false)
    expect(r.refusal.guard).toBe('runtime:udt-method')
  })
})
