import { describe, it, expect, vi } from 'vitest'
import { createLegendHoverPeek, legendZone, inZone, LEGEND_ZONE_PAD, DEFAULT_ZONE, LEGEND_PEEK_LINGER_MS } from './legendHoverPeek'

const rig = (zone) => {
  const timers = []
  const setPeek = vi.fn()
  const peek = createLegendHoverPeek({
    setPeek,
    zone: () => zone,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimer: (id) => { if (timers[id - 1]) timers[id - 1].fn = null },
  })
  const flush = () => { const t = timers.splice(0); t.forEach((x) => x.fn && x.fn()) }
  return { peek, setPeek, timers, flush }
}

describe('legendZone', () => {
  it('pads the last-drawn legend rect', () => {
    const z = legendZone({ left: 8, top: 40, width: 200, height: 150 })
    expect(z).toEqual({ left: 8 - LEGEND_ZONE_PAD, top: 40 - LEGEND_ZONE_PAD, right: 208 + LEGEND_ZONE_PAD, bottom: 190 + LEGEND_ZONE_PAD })
  })
  it('falls back to a top-left block of the pane before the legend was ever drawn', () => {
    expect(legendZone(null, 30)).toEqual({ left: 0, top: 30, right: DEFAULT_ZONE.width, bottom: 30 + DEFAULT_ZONE.height })
    expect(legendZone({ left: 0, top: 0, width: 0, height: 0 }, 0).right).toBe(DEFAULT_ZONE.width)
  })
  it('inZone is inclusive and refuses a missing zone', () => {
    const z = { left: 0, top: 0, right: 10, bottom: 10 }
    expect(inZone(z, 10, 10)).toBe(true)
    expect(inZone(z, 11, 5)).toBe(false)
    expect(inZone(null, 1, 1)).toBe(false)
  })
})

describe('createLegendHoverPeek', () => {
  const zone = { left: 0, top: 0, right: 100, bottom: 100 }

  it('a mouse entering the zone shows the legend once', () => {
    const { peek, setPeek } = rig(zone)
    peek.move({ pointerType: 'mouse' }, 50, 50)
    peek.move({ pointerType: 'mouse' }, 60, 60)
    expect(setPeek.mock.calls).toEqual([[true]])
  })

  it('leaving the zone hides after the linger, not instantly', () => {
    const { peek, setPeek, timers, flush } = rig(zone)
    peek.move({ pointerType: 'mouse' }, 50, 50)
    peek.move({ pointerType: 'mouse' }, 300, 300)
    expect(setPeek).toHaveBeenLastCalledWith(true)
    expect(timers[0].ms).toBe(LEGEND_PEEK_LINGER_MS)
    flush()
    expect(setPeek).toHaveBeenLastCalledWith(false)
  })

  it('returning within the linger cancels the hide', () => {
    const { peek, setPeek, flush } = rig(zone)
    peek.move({ pointerType: 'mouse' }, 50, 50)
    peek.move({ pointerType: 'mouse' }, 300, 300)
    peek.move({ pointerType: 'mouse' }, 40, 40)
    flush()
    expect(setPeek.mock.calls).toEqual([[true]])
  })

  it('pointer leaving the chart hides after the linger', () => {
    const { peek, setPeek, flush } = rig(zone)
    peek.move({ pointerType: 'mouse' }, 50, 50)
    peek.leave()
    flush()
    expect(setPeek).toHaveBeenLastCalledWith(false)
  })

  it('a touch never peeks', () => {
    const { peek, setPeek } = rig(zone)
    peek.move({ pointerType: 'touch' }, 50, 50)
    expect(setPeek).not.toHaveBeenCalled()
  })

  it('outside the zone with nothing shown does nothing', () => {
    const { peek, setPeek, timers } = rig(zone)
    peek.move({ pointerType: 'mouse' }, 300, 300)
    peek.leave()
    expect(setPeek).not.toHaveBeenCalled()
    expect(timers).toHaveLength(0)
  })

  it('reset hides immediately and cancels a pending linger', () => {
    const { peek, setPeek, flush } = rig(zone)
    peek.move({ pointerType: 'mouse' }, 50, 50)
    peek.move({ pointerType: 'mouse' }, 300, 300)
    peek.reset()
    expect(setPeek).toHaveBeenLastCalledWith(false)
    flush()
    expect(setPeek).toHaveBeenCalledTimes(2)
  })
})
