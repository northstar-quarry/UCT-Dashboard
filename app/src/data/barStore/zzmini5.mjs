import { createRegistry } from './registry'
import { keyOf } from './types'
const KEY = keyOf({ sym: 'AAPL', tf: '1' })
for (const [n, t, nowMs] of [['the test: 08:00Z = 03:00 ET', 1_800_000_000, Date.now()], ['same rows, clock inside', 1_800_000_000, 1_800_000_020_000], ['a session minute', Date.UTC(2027, 0, 14, 16, 0) / 1000, Date.UTC(2027, 0, 14, 16, 0, 20)]]) {
  const registry = createRegistry({ ctx: () => ({ nowMs }) })
  registry.dispatch(KEY, { type: 'rest-full', payload: { bars: [{ t: t - 60, o: 10, h: 11, l: 9, c: 10.4, v: 100 }, { t, o: 10, h: 11, l: 9, c: 10.4, v: 4 }] } })
  const s = registry.peek(KEY)
  console.log(n, '|', new Date(t * 1000).toISOString(), 'rows', s?.bars.map((b) => b.t - t), 'dev', s?.developing && s.developing.t - t, s?.error, s?.needsFull)
}
