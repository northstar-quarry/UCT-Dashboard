// (2026-12-08, review of #4330) THE INTRADAY TAIL CLASS READS THE CLOCK IT IS HANDED.
// classifyIntradayTail decides 'fresh' / 'behind' / 'gapped' for a held intraday copy (the bar store's held-rows check,
// the IDB and warm paths). Wed 2026-11-18, the SERVER reads 10:10:20 ET: a 5m copy ending at the 09:55 bucket misses the
// 10:00 and 10:05 buckets, two behind. A member clock 48 s SLOW (10:09:32) sees only the 10:00 bucket closed, one behind,
// inside the tolerance: 'fresh'. Handed the server's time, every member clock gets the server's verdict.
//   IT1 slow, fast and exact member clocks give the server's verdict when handed the server's time
//   IT2 CONTROL: the member's own clock (no clock handed) says 'fresh' on the slow PC, so the fixture can tell them apart
import { describe, it, expect, afterAll } from 'vitest'
import { pinWallClock } from '../testing/pinnedWallClock'
import { classifyIntradayTail } from './marketSession'

const S = Date.parse('2026-11-18T15:10:20Z')            // the server: 10:10:20 ET (EST)
const TAIL = Date.parse('2026-11-18T14:55:00Z') / 1000  // the copy's newest 5m bucket: 09:55 ET
const clock = pinWallClock('2026-11-18T15:10:20Z')
afterAll(() => clock.restore())
const at = (ms) => clock.retarget(new Date(ms).toISOString())

describe('classifyIntradayTail on the server clock', () => {
  it("IT1 slow, fast and exact member clocks give the server's verdict", () => {
    for (const [name, wall] of [['exact', S], ['48 s slow', S - 48_000], ['48 s fast', S + 48_000]]) {
      at(wall)
      expect(classifyIntradayTail(TAIL, '5', S), name).toBe('behind')
    }
  })
  it("IT2 CONTROL: the slow member's own clock calls it fresh", () => {
    at(S - 48_000)
    expect(classifyIntradayTail(TAIL, '5')).toBe('fresh')
    at(S)
    expect(classifyIntradayTail(TAIL, '5')).toBe('behind')
  })
})
