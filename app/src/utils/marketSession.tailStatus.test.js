// ⛔ (2026-12-09) THE CLIENT READS THE SERVER'S OWN DEFINITION OF A PROVEN TAIL (#4378 item 2). With no session running,
// a copy on a later day counts as settled on the server's proof through the last close AND a proven judgement. Only
// `verified` was accepted, but the server answers `current` for a thin name ONE BUCKET short of the close and proved
// through it (api/services/bars_fetch.py intraday_tail_status): that copy read UPDATING all weekend.
//   R1 RAIL: the client's sets are the server's (TAIL_STATUSES_PROVEN, TAIL_STATUS_UNPROVEN), read from its source
//   B1 Saturday, a Friday 15:50 tail (15:55 never printed), proved through 16:00, `current`: settled
//   B2 CONTROLS: the same `unverified`, or `current` with no proof through the close: not settled
//   B3 the switch's after-close lag guard is this rule's too: a proof that LANDED within TAIL_LAG_WINDOW_MS of the close
//      proves nothing (prefetch _closeProofLanded); one landed after it does; an unknown landing (a restored copy) is the proof's own time
//   B4 that rule is ONE function (proofLandedAfterClose), the switch's too
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intradayBarCurrentness, CURRENTNESS, TAIL_STATUSES_PROVEN, TAIL_STATUS_UNPROVEN, tailStatusProven, TAIL_LAG_WINDOW_MS, proofLandedAfterClose } from './marketSession'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const PY = readFileSync(resolve(ROOT, 'api/services/bars_fetch.py'), 'utf8').replace(/\r\n/g, '\n')
/** the server's tuple / string constant `name`, parsed from its definition line */
function pyConst(name) {
  const m = new RegExp(String.raw`^${name}\s*=\s*(.+)$`, 'm').exec(PY)
  if (!m) throw new Error(`${name} is not defined in bars_fetch.py`)
  return [...m[1].matchAll(/"([^"]+)"|'([^']+)'/g)].map((x) => x[1] ?? x[2])
}

const et = (iso, hh, mm) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + 5, mm) / 1000 }
const SAT = et('2026-12-05', 12, 0) * 1000
const FRI_1550 = et('2026-12-04', 15, 50)
const CLOSE = et('2026-12-04', 16, 0)
const LANDED = (CLOSE + 60) * 1000                              // the answer landed a minute after the close
const cur = (o) => intradayBarCurrentness({ tf: '5', pending: true, tailT: FRI_1550, nowMs: SAT, ...o })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("the client's proven tail statuses are the server's", () => {
  it('R1 RAIL: TAIL_STATUSES_PROVEN and TAIL_STATUS_UNPROVEN match bars_fetch.py', () => {
    const proven = pyConst('TAIL_STATUSES_PROVEN')
    expect(proven.length, 'NON-VACUITY: the server names proven statuses').toBeGreaterThan(0)
    expect([...TAIL_STATUSES_PROVEN].sort()).toEqual([...proven].sort())
    expect([TAIL_STATUS_UNPROVEN]).toEqual(pyConst('TAIL_STATUS_UNPROVEN'))
    for (const s of proven) expect(tailStatusProven(s), s).toBe(true)
    expect(tailStatusProven(TAIL_STATUS_UNPROVEN)).toBe(false)
    expect(tailStatusProven(null)).toBe(false)
  })
})

describe('a weekend copy one bucket short, proved through the close', () => {
  it('B1 `current` (the server: one bucket short WITH proof): settled, like `verified`', () => {
    expect(cur({ verifiedThrough: CLOSE, verifiedAt: LANDED, serverStatus: 'verified' }), 'NON-VACUITY: verified settles').toBe(CURRENTNESS.NO_EXPECTATION)
    expect(cur({ verifiedThrough: CLOSE, verifiedAt: LANDED, serverStatus: 'current' })).toBe(CURRENTNESS.NO_EXPECTATION)
  })
  it('B2 CONTROLS: `unverified`, or `current` without the proof through the close: not settled', () => {
    expect(cur({ verifiedThrough: CLOSE, serverStatus: 'unverified' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ verifiedThrough: CLOSE - 300, serverStatus: 'current' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ verifiedThrough: null, serverStatus: 'current' })).toBe(CURRENTNESS.UPDATING)
  })
  it('B3 a proof that landed within the lag window of the close proves nothing; after it, it does', () => {
    const at = (ms) => cur({ verifiedThrough: CLOSE, serverStatus: 'current', verifiedAt: CLOSE * 1000 + ms })
    expect(at(1000)).toBe(CURRENTNESS.UPDATING)
    expect(at(TAIL_LAG_WINDOW_MS - 1)).toBe(CURRENTNESS.UPDATING)
    expect(at(TAIL_LAG_WINDOW_MS)).toBe(CURRENTNESS.NO_EXPECTATION)
    expect(cur({ verifiedThrough: CLOSE, serverStatus: 'verified', verifiedAt: CLOSE * 1000 + 1000 }), 'verified too').toBe(CURRENTNESS.UPDATING)
  })
  it('B4 ONE landing rule for the store and the switch: an unknown landing is the time of the proof itself', () => {
    // a restored copy (no landing): proved through 16:00 exactly, built inside the lag window: no proof; through 16:01, one
    expect(cur({ verifiedThrough: CLOSE, serverStatus: 'current' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ verifiedThrough: CLOSE + 60, serverStatus: 'current' })).toBe(CURRENTNESS.NO_EXPECTATION)
    expect(proofLandedAfterClose(CLOSE, null, CLOSE * 1000)).toBe(false)
    expect(proofLandedAfterClose(CLOSE + 60, null, CLOSE * 1000)).toBe(true)
    expect(proofLandedAfterClose(CLOSE, LANDED, CLOSE * 1000)).toBe(true)
    expect(proofLandedAfterClose(CLOSE - 1, LANDED, CLOSE * 1000), 'short of the close').toBe(false)
    // the switch reads this same function (prefetch `_closeProofLanded`), never its own copy
    const src = readFileSync(resolve(ROOT, 'app/src/data/barStore/prefetch.js'), 'utf8')
    expect(src).toMatch(/function _closeProofLanded\(s, closeMs\) \{\s*return proofLandedAfterClose\(/)
  })
})
