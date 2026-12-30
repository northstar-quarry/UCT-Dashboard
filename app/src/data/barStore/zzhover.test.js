// REVIEW SCRATCH (never merged): what a cold row's read does when the pointer goes on (the authors' L19), on the head and today
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream } from './testing/fakeFeeds'
import { V } from './zzv'
import { before, after, save } from './zzreal.shared'
import { boot, name, at, tick } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
const out = {}
describe('a cold row, then another', () => {
  for (const v of ['head', 'old']) for (const hist of ['0', null]) it(`${v} history switch ${hist}`, async () => {
    vi.setSystemTime(at(10, 4, 30))
    if (hist == null) localStorage.removeItem('uct.barsHistory.enabled'); else localStorage.setItem('uct.barsHistory.enabled', hist)
    const stream = fakeStream(), w = boot({ ...V[v], pool: stream }), A = name(), B = name(), log = []
    const look = (when) => log.push([when, w.server.calls.map((c) => `${c.url.slice(0, 90)} done=${!!c.done} aborted=${!!c.opts?.signal?.aborted}`)])
    const run = async (ms) => { for (let i = 0; i < ms; i += 10) { await tick(10); await w.server.flush(10) } }
    w.pf.prefetchBarOnIntent(A, '5'); await run(150); look('A rested on 150 ms')
    w.pf.prefetchBarOnIntent(B, '5'); await run(150); look('B rested on 150 ms')
    out[`${v} ${hist}`] = log; save('hover', out)
    localStorage.removeItem('uct.barsHistory.enabled')
    expect(log.length).toBe(2)
    w.store.dispose?.()
  })
})
