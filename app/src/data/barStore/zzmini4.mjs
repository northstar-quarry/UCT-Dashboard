import { createRegistry } from './registry'
import { createLiveFeed } from './liveFeed'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { keyOf } from './types'
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} }
const KEY = keyOf({ sym: 'AAPL', tf: '1' })
const frame = (t, c, rev) => ({ sym: 'AAPL', tf: '1', t_s: t, rev, final: false, bar: { t: t * 1000, o: 10, h: 11, l: 9, c, v: 5 } })
for (const clock of [Date.now(), 1_800_000_000_000 + 20_000, Date.UTC(2026, 11, 29, 16, 0, 20)]) {
  const registry = createRegistry({ ctx: () => ({ nowMs: clock }) })
  const stream = fakeStream(), candle = fakeCandle(), prices = fakePrices()
  const live = createLiveFeed({ registry, pushEnabled: () => true, stream, candle, prices, now: () => clock })
  const t = Date.UTC(2027, 0, 14, 16, 0) / 1000
  registry.dispatch(KEY, { type: 'rest-full', payload: { bars: [{ t: t - 60, o: 10, h: 11, l: 9, c: 10.4, v: 100 }, { t, o: 10, h: 11, l: 9, c: 10.4, v: 4 }] } })
  const s0 = registry.peek(KEY)
  const seen = [], real = registry.dispatch.bind(registry)
  registry.dispatch = (key, action, ctx) => { if (key === KEY) seen.push(action.type); return real(key, action, ctx) }
  const offFull = live.attach(KEY), offAhead = live.attach(KEY, { pushOnly: true })
  stream.emit('AAPL', '1', frame(t, 10.5, 1))
  const one = seen.length
  offFull()
  stream.emit('AAPL', '1', frame(t, 10.6, 2))
  console.log(new Date(clock).toISOString(), 'rows', s0?.bars.map((b) => b.t - t), 'dev', s0?.developing && s0.developing.t - t, '| seen', one, seen.length, '| after', registry.peek(KEY)?.bars.map((b) => [b.t - t, b.src]), registry.peek(KEY)?.developing && [registry.peek(KEY).developing.t - t, registry.peek(KEY).developing.src])
}
