// REVIEW SCRATCH (never merged): see zzreal.shared.js; the times measured on production
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { V } from './zzv'
import { before, after, runReal } from './zzreal.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
describe('random presses, production times: headfix', () => {
  it('a chart asked for early (pointer, typing)', async () => { expect((await runReal(V.headfix, 'headfix', db, 300, { prod: true, ask: [-1000, 3500], seed: 777 })).n).toBe(300) }, 900_000)
  it('a row ahead of the arrow key', async () => { expect((await runReal(V.headfix, 'headfix', db, 160, { prod: true, ahead: true, ask: [-1000, 3000], seed: 778 })).n).toBe(160) }, 900_000)
})
