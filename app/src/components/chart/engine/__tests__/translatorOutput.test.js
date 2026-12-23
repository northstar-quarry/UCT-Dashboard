// app/src/components/chart/engine/__tests__/translatorOutput.test.js
//
// ⭐⭐ (2026-12-12, lane V) A CHANGE TO WHAT THE TRANSLATOR ANSWERS RAISES THE ENGINE NUMBER.
//
// A saved Pine script is stored as the document the translator made that day, and is translated again only when
// `SCRIPT_ENGINE_VERSION` goes up. ⚰️ Nothing failed when a change moved the output and left the number alone: the fix then
// reached new saves only, and every saved script kept the old answer (#5018 was reviewed green without its number).
//
// `translatorOutput.json` keeps, per engine number, one digest of every committed script's answer in both lanes: the host
// document (or the code it is refused with) and the bar-by-bar program (or its code). This file answers it again and compares.
//
// WHEN IT IS RED: raise the number in `scriptEngineVersion.js` above master's, with its note, then
//     UCT_RECORD_TRANSLATOR_OUTPUT=1 npx vitest run src/components/chart/engine/__tests__/translatorOutput.test.js
// ⛔ It refuses to rewrite a row that is already there: a number means one output, for good. Two PRs that took the same number
// meet as a conflict on that row, and the second one takes the next.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SCRIPT_ENGINE_VERSION } from '../scriptEngineVersion.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition.js'
import { buildRuntimeIr } from '../ast/pineRuntimeFrontend.js'

const REPO = path.resolve(process.cwd(), '..')
const STORE = path.join(process.cwd(), 'src/components/chart/engine/__fixtures__/translatorOutput.json')
const DIRS = ['corpus/committed', 'app/src/components/chart/engine/runtime/__fixtures__/hostParity/corpus', 'app/src/components/chart/engine/ast/__fixtures__/e96GetterArith']
/** Constructs the corpus does not hold: add a line when a change would otherwise move nothing here. */
const PROBES = {
  'probe/request-through-parameter': '//@version=5\nindicator("t")\ns1 = input.symbol("SPY")\nchg(sym) => request.security(sym, timeframe.period, close / close[1] - 1)\nplot(chg(s1))\nplot(chg("QQQ"))\n',
  'probe/map-walk-mode-correlation': '//@version=5\nindicator("t")\np = map.new<string, float>()\np.put("a", close)\np.put("b", open)\nfloat b = 0\nfor [k, v] in p\n    b := b + v\na = array.from(open, close, close)\nplot(array.mode(a) + b)\nplot(ta.correlation(b, close, 20))\n',
  'probe/call-run-comma-line': '//@version=4\nstudy("t")\na = 2, plot(close * a)\nhline(70), hline(30), \nplot(sma(close, 5)), plot(open)\n',
  'probe/pivot-in-own-function-in-block': '//@version=6\nindicator("t")\nown(x) => ta.pivothigh(x, 2, 2)\nfloat b = na\nif close > open\n    b := own(high)\nplot(b)\n',
  'probe/top-level-call-in-block': '//@version=6\nindicator("t")\nn = ta.barssince(close > close[5])\nfloat v = na\nif close > open\n    v := n\nplot(v)\n',
  'probe/cross': '//@version=6\nindicator("t")\nvar float s = 0.0\ns := s + close\nplot(ta.cross(math.round(close), math.round(ta.sma(close, 5))) ? 1 : 0)\nplot(ta.cross(s, close) ? 1 : 0)\n',
  'probe/block-name-in-a-loop': '//@version=6\nindicator("t")\nvar float s = 0.0\nif bar_index % 3 == 0\n    a = close * 2 - open\n    for k = 0 to 2\n        s := s + nz(a[k])\nplot(s)\n',
  'probe/else-arm-draw': '//@version=6\nindicator("t", overlay = true)\ndown = close < open\nl1 = down ? na : line.new(bar_index, low, bar_index, high)\nb2 = down ? na : box.new(bar_index, high, bar_index, low)\nf4() =>\n    ln = down ? na : line.new(bar_index, open, bar_index, close)\n    ln\nf4()\nplot(na(l1) ? 1 : 0)\n',
  'probe/block-local-history': '//@version=6\nindicator("t")\nvar float s = 0.0\nif close > open\n    a = high - low\n    s := a[2] + s\nplot(s)\n',
  'probe/var-written-whole': '//@version=5\nindicator("t")\nvar x = 0.0\nx := close\nplot(x)\n',
  'probe/v6-crossing-in-or': '//@version=6\nindicator("t")\nc = ta.crossover(close, ta.sma(close, 20))\nplot(c or close > open ? 1 : 0)\nplot(not c ? 1 : 0)\n',
  'probe/v6-number-history': '//@version=6\nindicator("t")\nvar int d = 1\nif close > open\n    d := 0\nplot(nz(d[1], 7))\n',
  'probe/direct-call-in-a-drawing': '//@version=5\nindicator("t", overlay = true)\nif close > open\n    label.new(bar_index, low - ta.atr(14), "L")\nplot(close)\n',
  'probe/own-request-in-block': '//@version=6\nindicator("t")\na = request.security(syminfo.tickerid, "", ta.ema(close, 5))\nvar float s = 0.0\nif close > open\n    s := s + a\nplot(s)\n',
  'probe/force-overlay': '//@version=6\nindicator("t")\nr = ta.rsi(close, 14)\nplot(r)\nif ta.crossunder(r, 40)\n    label.new(bar_index, low, "L", force_overlay = true)\n    line.new(bar_index, r, bar_index + 1, r)\n    box.new(bar_index, high, bar_index + 1, low, force_overlay = true)\n',
  'probe/constant-only': '//@version=6\nindicator("t")\nplot(1, "Heat", color = close > open ? color.green : color.red, style = plot.style_columns)\nplot(50, "Mid", show_last = 5)\n',
  'probe/window-held-colour': '//@version=6\nindicator("t")\ntone(len) =>\n    hh = ta.highest(high, len)\n    close > hh[1] ? color.green : color.red\nplot(close, "Row", color = tone(3))\n',
  'probe/bands-sharing-a-plot': '//@version=5\nindicator("t")\nm = plot(close)\nu = plot(close + 5)\nd = plot(close - 7)\nfill(m, u, color.new(color.red, 80))\nfill(m, d, color.new(color.lime, 80))\n',
  'probe/run-band-and-switched-bar-colour': '//@version=4\nstudy("t")\non = input(false)\nvar float s = 0.0\ns := s + close\nm = plot(s)\nu = plot(s + 5)\nfill(m, u, close > open ? color.red : color.lime)\nbarcolor(on ? color.red : na)\nplotshape(s > 0, color = close > open ? color.red : color.lime)\n',
  'probe/panel-text-run': '//@version=5\nindicator("t", overlay=true)\npanel(_line, _text) =>\n    _acc = ""\n    for _l = 0 to _line\n        _acc := _acc + "\\n"\n    _acc := _acc + _text\n    var label _la = na\n    label.delete(_la)\n    _la := label.new(bar_index, high, text = _acc)\npanel(2, "Top")\n',
}
const BARS = Array.from({ length: 300 }, (_, i) => { const c = 100 + 10 * Math.sin(i / 9) + i / 20; return { t: 1700000000 + i * 86400, o: c - 0.5, h: c + 1, l: c - 1.5, c, v: 1e6 + i * 1000 } })

/** ⛔ Its constants are folded with Math.sin / exp / log, whose last digit is the JavaScript engine's: not one answer per number. */
const PER_V8 = new Set(['corpus/transcendental.pine'])

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16)
/** Keys in order, and the engine's own number left out: it moves with every bump. */
const canonical = (x) => JSON.stringify(x, (k, v) => (k === 'engineVersion' ? undefined
  : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((n) => [n, v[n]])) : v))
const answer = (make) => { try { return make() } catch (e) { return `threw:${(e && e.guard) || (e && e.name)}` } }
export const answersOf = (source) => [
  answer(() => { const r = memberPaneDefinition({ source, id: 'u_000000000001', name: 'x' }); return r.ok ? sha(canonical(r.definition)) : `refused:${r.guard}` }),
  answer(() => { const r = buildRuntimeIr(source, { bars: BARS, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' }); return r.ok ? sha(canonical(r.ir)) : `refused:${r.refusal && r.refusal.guard}` }),
]

const scripts = () => [
  ...DIRS.flatMap((d) => fs.readdirSync(path.join(REPO, d)).filter((f) => f.endsWith('.pine')).sort().map((f) => [`${d.split('/').pop()}/${f}`, fs.readFileSync(path.join(REPO, d, f), 'utf8').replace(/\r\n/g, '\n')])),
  ...Object.entries(PROBES),
].filter(([id]) => !PER_V8.has(id))

describe('what the translator answers belongs to one engine number', () => {
  it('every committed script is answered as this number recorded it', () => {
    const now = Object.fromEntries(scripts().map(([id, src]) => [id, answersOf(src)]))
    expect(Object.keys(now).length).toBeGreaterThan(250)
    const digest = sha(JSON.stringify(now))
    const kept = JSON.parse(fs.readFileSync(STORE, 'utf8'))
    if (process.env.UCT_RECORD_TRANSLATOR_OUTPUT && !process.env.CI) {
      const was = kept.engines[SCRIPT_ENGINE_VERSION]
      if (was && was !== digest) throw new Error(`engine ${SCRIPT_ENGINE_VERSION} already has its output: raise SCRIPT_ENGINE_VERSION first`)
      const engines = { ...kept.engines, [SCRIPT_ENGINE_VERSION]: digest }
      fs.writeFileSync(STORE, `${JSON.stringify({ engines, answers: now }, null, 1)}\n`)
      return
    }
    const moved = Object.keys({ ...kept.answers, ...now }).filter((id) => JSON.stringify(kept.answers[id]) !== JSON.stringify(now[id]))
    expect(moved, `the translator answers these scripts differently from engine ${SCRIPT_ENGINE_VERSION}'s record: raise SCRIPT_ENGINE_VERSION above master's and record it (how: the top of this file)`).toEqual([])
    expect(kept.engines[SCRIPT_ENGINE_VERSION], `engine ${SCRIPT_ENGINE_VERSION} has no recorded output: record it (how: the top of this file)`).toBe(digest)
  }, 180000)

  it('CONTROL: the two lanes are read, and one changed word of a script moves both', () => {
    const src = PROBES['probe/force-overlay']; const a = answersOf(src); const b = answersOf(src.replaceAll('14', '15'))
    expect(a[0]).toMatch(/^[0-9a-f]{16}$/); expect(a[1]).toMatch(/^[0-9a-f]{16}$/)
    expect(b[0]).not.toBe(a[0]); expect(b[1]).not.toBe(a[1])
    expect(answersOf(src.replaceAll('force_overlay = true', 'force_overlay = false'))[0]).not.toBe(a[0])
  })
})
