// REVIEW SCRATCH (never merged): see zzreal.shared.js; any minute's roll, inside 5m and 60m candles too, cold names too
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { V } from './zzv'
import { before, after, runReal } from './zzreal.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
describe('random presses, any minute: twojust', () => {
  it('a chart asked for early (pointer, typing)', async () => { expect((await runReal(V.twojust, 'twojust', db, 240, { prod: true, mid: true, ask: [-1000, 4500], seed: 5151 })).n).toBe(240) }, 900_000)
  it('a row ahead of the arrow key', async () => { expect((await runReal(V.twojust, 'twojust', db, 120, { prod: true, mid: true, ahead: true, ask: [-1000, 4500], seed: 5152 })).n).toBe(120) }, 900_000)
})
