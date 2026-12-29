// REVIEW SCRATCH (never merged): see zzreal.shared.js
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { V } from './zzv'
import { before, after, runReal } from './zzreal.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
describe('random presses, the server as bars-api answers around a roll: candfix', () => {
  it('a chart asked for early (pointer, typing)', async () => { expect((await runReal(V.candfix, 'candfix', db, 200)).n).toBe(200) }, 900_000)
  it('a row ahead of the arrow key', async () => { expect((await runReal(V.candfix, 'candfix', db, 160, { ahead: true, seed: 99 })).n).toBe(160) }, 900_000)
})
