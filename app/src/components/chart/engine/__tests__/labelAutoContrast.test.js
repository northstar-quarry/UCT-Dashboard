// app/src/components/chart/engine/__tests__/labelAutoContrast.test.js — visual step 12
//
// A label that names no text colour is written in white (TradingView's default) unless its solid body is so light
// that white reads below 3:1; then in the dark ink. A named text colour is never changed. Measured at the product's
// own painter (`paintObjects`), by the colour each `fillText` is drawn in. (The render rail's runner has no fonts,
// so a text golden would draw no text: the colour is read here instead.)
import { describe, it, expect } from 'vitest'
import { paintObjects, autoLabelTextColor, LABEL_DARK_INK } from '../objectCanvas'

function spyCtx() {
  const calls = []
  const ctx = new Proxy({ fillStyle: '#000', strokeStyle: '#000', textAlign: 'center', canvas: { width: 800, height: 400 } }, {
    get(t, k) {
      if (k in t) return t[k]
      if (k === 'measureText') return (s) => ({ width: String(s).length * 7 })
      if (k === 'fillText') return (s) => { calls.push([String(s), t.fillStyle]) }
      return () => {}
    },
    set(t, k, v) { t[k] = v; return true },
  })
  return { ctx, calls }
}
const m = { x: (i) => 10 + i * 2, y: (p) => 400 - p, barAt: () => null, timeToX: (i) => 10 + i * 2, priceToY: (p) => 400 - p }

const inkOf = (label) => {
  const { ctx, calls } = spyCtx()
  paintObjects(ctx, { labels: [{ id: 1, x: 50, y: 100, yloc: 'price', text: 'GO', style: 'label_down', size: 'normal', ...label }] }, m)
  return calls.find(([s]) => s === 'GO')?.[1]
}

describe('auto-contrast label text', () => {
  it('the rule: light solid bodies take the dark ink; dark, translucent or unknown bodies keep white', () => {
    expect(autoLabelTextColor('#ffeb3b')).toBe(LABEL_DARK_INK)
    expect(autoLabelTextColor('#ffffff')).toBe(LABEL_DARK_INK)
    expect(autoLabelTextColor('#2962ff')).toBe('#FFFFFF')
    // white still reads at 3:1 or better (3.49), though the dark ink would read better: TradingView's white stands
    expect(autoLabelTextColor('#ef5350')).toBe('#FFFFFF')
    expect(autoLabelTextColor('#ffeb3b33')).toBe('#FFFFFF')
    expect(autoLabelTextColor('rgba(255,255,0,1)')).toBe('#FFFFFF')
    expect(autoLabelTextColor(undefined)).toBe('#FFFFFF')
  })

  it('the painter writes a yellow label in the dark ink, a blue one in white, and keeps a named colour', () => {
    const yellow = inkOf({ color: '#ffeb3b' })
    if (yellow === undefined) return expect.fail('the painter drew no text: the spy context is not one paintObjects draws on')
    expect(yellow).toBe(LABEL_DARK_INK)
    expect(inkOf({ color: '#2962ff' })).toBe('#FFFFFF')
    expect(inkOf({ color: '#ffeb3b', textcolor: '#ff0000' })).toBe('#ff0000')
  })
})
