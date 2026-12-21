// @vitest-environment node
// ⭐ (2026-12-20) THE SEED ALONE, AND NOTHING NEWER EXISTS: ITS RULE READS 'ok' (engine._seedOnlyWhy). The nightly sweeps of
// 2026-12-17 and 2026-12-18 (02:00 ET) filed 37-41% of their misses as 'device-miss(seed-only:no-day)': the live overlay holds
// no day between the extended close and 04:00, so every device read said 'seed-only:no-day', yet the device rule painted
// those very copies ('pre' = 'paints'): each was complete through the last closed session. The same switches in the
// market-hours sweep read 'ext:ok' and were filed as 'copy-bypassed(prepare)'. The word follows the copy's own stamp and the
// device rule's clock rule (fresh.deviceCopyFresh), never the overlay's state alone; the answer itself never changes.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { isRthBar } from '../../components/chart/barTime'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { createLiveOverlay } from './live'
import { seedPackOf } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const SYM = 'AAA'      // the main pack's
const OTHER = 'BBB'    // the ext pack's (x5) and the extended-hours ext pack's (y5)
const ET = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h + 5, mi)   // November-December: EST (UTC-5)

/** Every 5m bucket of `iso` from 04:00 to 20:00 ET (EST), at price `px`. */
const dayOf = (iso, px = 99) => {
  const [y, m, d] = iso.split('-').map(Number)
  const open = ET(y, m, d, 4) / 1000
  return Array.from({ length: 192 }, (_, i) => ({ t: open + i * 300, o: px, h: px + 0.5, l: px - 0.5, c: px + 0.25, v: 1000 + i }))
}
const rth = (rows) => rows.filter((b) => isRthBar(b.t))

async function device(asof, next) {
  let NOW = NaN
  const files = {
    'b1/5': seedPackOf({ [SYM]: rth(dayOf(asof)) }, { tf: '5', asof, build: 'b1' }),
    'b1/x5': seedPackOf({ [OTHER]: rth(dayOf(asof, 7)) }, { tf: '5', asof, build: 'b1' }),
    'h1/5': seedPackOf({ [SYM]: dayOf(asof) }, { tf: '5', asof, build: 'h1' }),
    'h1/y5': seedPackOf({ [OTHER]: dayOf(asof, 7) }, { tf: '5', asof, build: 'h1' }),
  }
  const entry = (k, extra = {}) => ({ url: k, bytes: files[k].length, sha256: sha(files[k]), complete: { proven: true }, ...extra })
  const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async (u) => new Response(files[u]), now: () => NOW })
  await eng.ingestAll({ v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('b1/5') }, ext: { 5: entry('b1/x5') }, splits: { session: next, symbols: {} } })
  await eng.ingestEth({ v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 5: entry('h1/5') }, ext: { 5: entry('h1/y5', { build: 'h1' }) } })
  // the live overlay attached, and NO frame applied: the feed holds no day (live.js 'no-day')
  const overlay = createLiveOverlay({ nameOf: (s) => eng.seedName(s), eth: true, ethNames: () => eng.ethNames() })
  eng.attachLive(overlay)
  const at = (ms) => { NOW = ms; return eng }
  const words = (ms) => { at(ms); return [eng.why(SYM, '5'), eng.why(OTHER, '5'), eng.why(SYM, 'e5'), eng.why(OTHER, 'e5')] }
  const answers = (ms) => {
    at(ms)
    return [SYM, OTHER].flatMap((s) => ['5', 'e5'].map((tf) => { const c = eng.read(s, tf); return c && [c.t.length, c.t.at(-1), c.c.at(-1), c.through] }))
  }
  return { eng, overlay, at, words, answers }
}

const OK = ['ok', 'ext:ok', 'ok', 'ext:ok']
const NO_DAY = ['seed-only:no-day', 'ext:seed-only:no-day', 'seed-only:no-day', 'ext:seed-only:no-day']

describe("the seed alone, while nothing newer exists: 'ok'", () => {
  it('02:00 ET the night after its as-of session (the nightly sweep): every copy, main and ext, regular and extended, reads ok', async () => {
    const d = await device('2026-11-17', '2026-11-18')
    expect(d.overlay.state().day, 'the overlay holds no day').toBeNull()
    expect(d.words(ET(2026, 11, 18, 2))).toEqual(OK)
    // the evening of the as-of day itself, after the extended close: the same
    expect(d.words(ET(2026, 11, 17, 21, 30))).toEqual(OK)
  })

  it('THE ANSWER NEVER MOVES: only the word (the copy and its stamp are the same at any hour)', async () => {
    const d = await device('2026-11-17', '2026-11-18')
    const night = d.answers(ET(2026, 11, 18, 2))
    expect(night.every((x) => Array.isArray(x) && x[0] > 0)).toBe(true)
    expect(d.answers(ET(2026, 11, 18, 11))).toEqual(night)
    expect(d.answers(ET(2026, 11, 18, 17))).toEqual(night)
  })

  it('newer bars exist: the overlay\'s own word stays (in the session, before the regular open for an extended copy, after the next close)', async () => {
    const d = await device('2026-11-17', '2026-11-18')
    // 11:00 ET of the next session with the feed silent: the copy lacks this morning
    expect(d.words(ET(2026, 11, 18, 11))).toEqual(NO_DAY)
    // 06:00 ET: the pre-market has bars, the regular session none yet. The regular copy holds all there is; the extended does not
    expect(d.words(ET(2026, 11, 18, 6))).toEqual(['ok', 'ext:ok', 'seed-only:no-day', 'ext:seed-only:no-day'])
    // 17:00 ET after the next session's close: that whole session is missing (a session later the split guard refuses it)
    expect(d.words(ET(2026, 11, 18, 17))).toEqual(NO_DAY)
  })

  it("no overlay attached (the feed never started): 'ok' at night, 'seed-only:no-overlay' in the session", async () => {
    const d = await device('2026-11-17', '2026-11-18')
    d.eng.attachLive(null)
    expect(d.words(ET(2026, 11, 18, 2))).toEqual(OK)
    expect(d.words(ET(2026, 11, 18, 11))).toEqual(['seed-only:no-overlay', 'ext:seed-only:no-overlay', 'seed-only:no-overlay', 'ext:seed-only:no-overlay'])
  })

  it('a weekend and a holiday after the as-of session are the market calendar\'s, never the wall\'s', async () => {
    // Friday 2026-11-20: all Saturday and Sunday, and Monday before 04:00, nothing newer exists
    const fri = await device('2026-11-20', '2026-11-23')
    for (const ms of [ET(2026, 11, 21, 12), ET(2026, 11, 22, 23), ET(2026, 11, 23, 3)]) expect(fri.words(ms)).toEqual(OK)
    expect(fri.words(ET(2026, 11, 23, 10))).toEqual(NO_DAY)
    // Wednesday 2026-11-25: Thanksgiving (11-26) is no session
    const wed = await device('2026-11-25', '2026-11-27')
    expect(wed.words(ET(2026, 11, 26, 12))).toEqual(OK)
    // ...and on the early-close Friday after it, the copy lacks that session from its 09:30 open, before and after its 13:00 close
    expect(wed.words(ET(2026, 11, 27, 12))).toEqual(NO_DAY)
    expect(wed.words(ET(2026, 11, 27, 14))).toEqual(NO_DAY)
  })
})
