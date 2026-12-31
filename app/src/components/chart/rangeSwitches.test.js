// app/src/components/chart/rangeSwitches.test.js
//
// (2026-12-29) What each range / Origin switch says with no word from the browser, with '0', with '1', and with no storage at all.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rangeOn } from './rangeSwitches'

const KEY = { asked: 'uct.chart.rangeAsked', ahead: 'uct.chart.rangeReadAhead', reads: 'uct.chart.rangeReads',
  wait: 'uct.chart.rangeWait', origin: 'uct.chart.originWait', place: 'uct.chart.originPlace', young: 'uct.chart.youngRange' }

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

describe('the range and Origin switches', () => {
  for (const [name, key] of Object.entries(KEY)) {
    it(`${name}: on unless the browser says 0`, () => {
      localStorage.clear()
      expect(rangeOn(name), 'no word').toBe(true)
      localStorage.setItem(key, '0')
      expect(rangeOn(name), "'0'").toBe(false)
      localStorage.setItem(key, '1')
      expect(rangeOn(name), "'1'").toBe(true)
      localStorage.setItem(key, 'yes')
      expect(rangeOn(name), 'another word').toBe(true)
    })
    it(`${name}: a browser with no storage, or one that refuses it, is a browser that said nothing`, () => {
      vi.stubGlobal('localStorage', undefined)
      expect(rangeOn(name), 'no storage').toBe(true)
      vi.stubGlobal('localStorage', { getItem: () => { throw new Error('refused') } })
      expect(rangeOn(name), 'refused').toBe(true)
    })
  }
})
