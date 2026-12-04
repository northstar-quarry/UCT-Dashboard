// Research Lab · signals on the chart (owner 2026-12-01): every firing of the ledger's detectors, as dates.
import { describe, it, expect } from 'vitest'
import { signalRows, scanSignals, eventMarks, SIGNALS, SIGNAL_BY_KEY, SIGNAL_FIELDS } from './signalMarkers'
import { EVENT_DEFS } from '../views/breadthEvents'

const day = i => {
  const d = new Date(Date.UTC(2020, 0, 1 + i))
  return d.toISOString().slice(0, 10)
}

/** A washout (advancers 30%) then a thrust (80%), S&P rising after. */
function thrustPayload() {
  const n = 80
  const dates = Array.from({ length: n }, (_, i) => day(i))
  const adv = dates.map((_, i) => (i < 30 ? 300 : i < 42 ? 800 : 520))
  const dec = adv.map(a => 1000 - a)
  const series = Object.fromEntries(SIGNAL_FIELDS.map(k => [k, dates.map(() => null)]))
  series.advancing = adv
  series.declining = dec
  const price = dates.map((_, i) => 100 + i)
  return { dates, series, ftd: [day(35)], price }
}

describe('signalMarkers', () => {
  it('every ledger signal has plain words: what it is, what it is made of, a short label, when it fires', () => {
    expect(SIGNALS.map(s => s.key)).toEqual(EVENT_DEFS.map(d => d.key))
    for (const s of SIGNALS) {
      expect(s.what.length, s.key).toBeGreaterThan(20)
      expect(s.madeOf.length, s.key).toBeGreaterThan(10)
      expect(s.short.length, s.key).toBeLessThanOrEqual(9)
      expect(s.definition.length, s.key).toBeGreaterThan(10)
    }
  })

  it('a washout then a thrust fires the Zweig signal once, on the day the EMA crosses 0.615', () => {
    const rows = signalRows(thrustPayload())
    expect(rows[0].date).toBe(day(79))          // newest-first, as the model reads
    const scan = scanSignals(rows)
    expect(scan.zweig.measurable).toBe(true)
    expect(scan.zweig.dates).toHaveLength(1)
    const fired = scan.zweig.dates[0]
    expect(fired > day(30) && fired <= day(40)).toBe(true)
    // FTD rides the collector's own flag
    expect(scan.ftd.dates).toEqual([day(35)])
    // a signal whose field never arrived is unmeasurable, not "never fired"
    expect(scan.hvcSurge.measurable).toBe(false)
    // an FTD list that arrived empty = measured, none fired; no list at all = unmeasurable
    expect(scanSignals(signalRows({ ...thrustPayload(), ftd: [] })).ftd).toMatchObject({ measurable: true, dates: [] })
    expect(scanSignals(signalRows({ ...thrustPayload(), ftd: null })).ftd.measurable).toBe(false)
  })

  it('forward returns: the S&P after each firing, per horizon; too recent for a horizon is not counted', () => {
    const scan = scanSignals(signalRows(thrustPayload()))
    const [m1, m3] = scan.zweig.forward
    expect(m1).toMatchObject({ label: '1 month', n: 1, higher: 1 })
    expect(m3).toMatchObject({ label: '3 months', n: 0 })
  })

  it('event rules: date order, the picked signals only, labels thinned so they never crowd', () => {
    const dates = Array.from({ length: 100 }, (_, i) => day(i))
    const scan = { zweig: { dates: [day(10), day(12), day(40)] }, ftd: { dates: [day(11), day(70)] }, vol90up: { dates: [day(50)] } }
    const marks = eventMarks(scan, ['zweig', 'ftd'], dates, { gap: 8 })
    expect(marks.map(m => m.date)).toEqual([day(10), day(11), day(12), day(40), day(70)])
    expect(marks.map(m => m.label)).toEqual([SIGNAL_BY_KEY.zweig.short, null, null, SIGNAL_BY_KEY.zweig.short, 'FTD'])
    // every mark keeps its short name, for the focused one's label
    expect(marks.every(m => m.short)).toBe(true)
    // a firing outside the loaded dates is not drawn
    expect(eventMarks({ zweig: { dates: ['1999-01-01'] } }, ['zweig'], dates)).toEqual([])
  })
})
