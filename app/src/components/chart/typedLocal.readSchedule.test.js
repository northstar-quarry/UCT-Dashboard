// @vitest-environment node
// ⭐ (2026-12-23, data/deviceStore/readSchedule) THE HOSTS' HALF OF THE READ SCHEDULE.
//   TL1 the typed lane tells what is typed now: a text's top is on the path of the next key, the name typed through and the
//       text's other completions are not; end() closes the session (nothing waits after it)
//   TL2 a text's reads run inside one batch (batchOpen while the lane asks them)
//   TL4 the guess slot (one guess in the worker at a time) is not held by a guess the member typed past (its answer waits for
//       idle): the newest guess is read at once; (negative) a guess still on the path waits its turn as before
//   TL3 the host's group reads for a typed name (primeTypedIntent) run inside one batch; (negative) with no board, nothing
import { describe, it, expect, beforeEach } from 'vitest'
import { createTypedLocal } from './typedLocal'
import { answerMayWait, batchOpen, _resetReadSchedule } from '../../data/deviceStore/readSchedule'
import { primeTypedIntent } from '../../pages/charts/widgets/typedIntentPrime'
import { registerMember, chartGroupKey } from '../../hooks/handoffGroups'

beforeEach(() => { _resetReadSchedule() })

const lane = (log) => createTypedLocal({
  deviceWarm: (s, tf) => { log.push({ s, tf, batch: batchOpen() }); return Promise.resolve(true) },
  devicePaints: () => false, publish: () => true, settleMs: 80,
  timers: { set: () => 1, clear: () => {} },
  deviceAhead: (s, tf) => { log.push({ s, tf, ahead: true, batch: batchOpen() }); return Promise.resolve(true) },
})
const ctx = { center: 'SPY', tf: '5', covers: () => false, alsoTfs: ['5', 'D'] }

describe('the typed lane tells the device client what is typed now', () => {
  it('TL1 top now; typed-through and other completions wait; end() closes the session', () => {
    const t = lane([])
    t.report(['AAP', 'AAPL', 'AAPD'], ctx)
    expect(answerMayWait('AAP'), 'the top is on the path of the next key').toBe(false)
    expect(answerMayWait('AAPL'), 'a completion the member is not on').toBe(true)
    t.report(['AAPL'], ctx)
    expect(answerMayWait('AAP'), 'typed through').toBe(true)
    expect(answerMayWait('AAPL')).toBe(false)
    expect(answerMayWait('MSFT'), '(negative) a name never typed').toBe(false)
    t.end()
    expect(answerMayWait('AAP'), 'the search closed').toBe(false)
  })

  it('TL2 a text\'s reads are asked inside one batch', async () => {
    const log = []
    const t = lane(log)
    t.report(['AAPL', 'AAPD'], ctx)
    expect(log.length, 'NON-VACUITY: the lane read').toBeGreaterThan(0)
    expect(log.every((x) => x.batch === true)).toBe(true)
    expect(batchOpen(), 'open for the microtask turns of the task').toBe(true)
    for (let i = 0; i < 40; i++) await Promise.resolve()
    expect(batchOpen(), '...then closed').toBe(false)
  })
})

describe('the guess slot', () => {
  const guessLane = (aheads) => createTypedLocal({
    deviceWarm: () => Promise.resolve(true), devicePaints: () => false, publish: () => true, settleMs: 80,
    timers: { set: () => 1, clear: () => {} },
    deviceAhead: (s) => { aheads.push(s); return new Promise(() => {}) },   // never answered (held, or slow)
  })
  it('TL4 a guess typed past frees the slot for the newest guess', () => {
    const aheads = []
    const t = guessLane(aheads)
    t.report(['GOO', 'GOOG'], { ...ctx, alsoTfs: [], ahead: 'GOOG' })
    expect(aheads).toEqual(['GOOG'])
    t.report(['NVD', 'NVDA'], { ...ctx, alsoTfs: [], ahead: 'NVDA' })
    expect(aheads, 'GOOG is typed past: NVDA is read now').toEqual(['GOOG', 'NVDA'])
  })
  it('TL4 (negative) a guess still on the path keeps the slot', () => {
    const aheads = []
    const t = guessLane(aheads)
    t.report(['GOO', 'GOOG'], { ...ctx, alsoTfs: [], ahead: 'GOOG' })
    t.report(['GOOG', 'GOOGL'], { ...ctx, alsoTfs: [], ahead: 'GOOGL' })   // GOOG is the top now: on the path
    expect(aheads).toEqual(['GOOG'])
  })
})

describe('the host\'s group reads', () => {
  it('TL3 primeTypedIntent asks every member inside one batch; (negative) no board, nothing', () => {
    const scope = {}
    const seen = []
    const offs = ['a', 'b', 'c'].map((id) => registerMember(scope, chartGroupKey('A'), id, {
      canShowNow: () => null, showDecided: () => null, tf: () => '5',
      primeNow: (s) => { seen.push({ id, s, batch: batchOpen() }); return Promise.resolve(true) },
    }))
    primeTypedIntent(scope, 'A', 'NVDA')
    expect(seen.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(seen.every((x) => x.batch === true && x.s === 'NVDA')).toBe(true)
    expect(primeTypedIntent(null, 'A', 'NVDA')).toBeUndefined()
    offs.forEach((f) => f())
  })
})
