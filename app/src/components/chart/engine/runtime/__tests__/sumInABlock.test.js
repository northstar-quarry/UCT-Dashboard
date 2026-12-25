// app/src/components/chart/engine/runtime/__tests__/sumInABlock.test.js
//
// ─── `math.sum` KEEPS ITS HISTORY AS `ta.sma` DOES ──────────────────────────────────────────────────────────────────
//
// `hist-check-648` (NYSE:RDDT 1D): `math.sum(volume, 100)` in `if barstate.islast` is NaN, it has run once. Only names beginning with `ta.`
// were asked, so in a block or an arm the sum was the last hundred BARS'. Each place is held to `ta.sma(volume, 5) * 5` in the same one.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeDoor, openDoor, paste, walk } from './memberDoorRun.js'
import { oneExecutionTokens, isTaCallName } from '../../ast/objectFnInline.js'
import { lexPine } from '../../ast/pine.js'

vi.setConfig({ testTimeout: 60000 })
beforeEach(openDoor)
afterEach(closeDoor)

const bars = walk(5, 60)
const drawn = (body) => {
  const r = paste(`//@version=6\nindicator("t", overlay = true)\n${body}`, { bars })
  expect(r.ok, r.reason).toBe(true)
  expect(r.errors).toEqual({})
  return { plots: r.plots.map((c) => c.map((v) => (Number.isFinite(v) ? Math.round(v) : null))), texts: ((r.objects && r.objects.live) || []).map((o) => o.props.text) }
}
const whole = (f) => ({ sum: f('math.sum(volume, 5)'), sma: f('(ta.sma(volume, 5) * 5)') })

it.each([
  ['a block', (x) => `float v = na\nif bar_index % 2 == 0\n    v := ${x}\nplot(v)`],
  ['an arm', (x) => `plot(bar_index % 3 == 0 ? ${x} : na)`],
  ['a drawing in a block', (x) => `if close > open\n    label.new(bar_index, high, str.tostring(math.round(${x})))\nplot(close)`],
])('%s', (_, f) => {
  const { sum, sma } = whole(f)
  const got = drawn(sum)
  expect(got).toEqual(drawn(sma))
  // (and not the sum of every bar)
  const every = bars.map((b, i) => (i < 4 ? null : Math.round(bars.slice(i - 4, i + 1).reduce((a, x) => a + x.v, 0))))
  const seen = got.texts.length ? got.texts.map(Number) : got.plots[0].filter((v) => v !== null)
  expect(seen.length).toBeGreaterThan(5)
  expect(seen.filter((v) => every.includes(v)).length).toBeLessThan(seen.length / 2)
})

it('on the one run of a last-bar block: missing, and the value of a length of one is not guessed', () => {
  const read = (text) => oneExecutionTokens([lexPine(text)].map((x) => x.tokens || x)[0].filter((t) => t.kind !== 'newline' && t.kind !== 'eof'), { isPunct: (t, v) => !!t && t.kind === 'punct' && t.value === v }, { flagRest: true })
  expect(isTaCallName('math.sum')).toBe(true)
  expect(isTaCallName('math.max')).toBe(false)
  expect(read('math.sum(volume, 100)').toks.map((t) => t.value).join('')).toBe('na')
  expect(read('math.sum(volume, 1)').left).not.toBeNull()
})
