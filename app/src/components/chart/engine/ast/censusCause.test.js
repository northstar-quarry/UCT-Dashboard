// ⭐ CENSUS-CAUSE — every refusal and every dropped object op carries a short structured cause code
// and an identifier subject, stamped where the guard DECIDED (`PineRefusal.withCause`), never parsed
// out of the message. Synthetic fixtures only.
import { describe, it, expect } from 'vitest'
import { translatePine, causeSubject, PineRefusal } from './pine'
import { causeOf, dropCausesOf } from './censusCause'

const v6 = (body) => `//@version=6\nindicator("t")\n${body}\n`
const refusalsOf = (src) => (translatePine(src).refusals || [])
const requestRefusal = (src) => refusalsOf(src).find((r) => r.guard === 'pine:request')

describe('census cause codes', () => {
  it('causeSubject keeps identifiers and drops prose', () => {
    expect(causeSubject('timeframe.in_seconds')).toBe('timeframe.in_seconds')
    expect(causeSubject('240')).toBe('240')
    expect(causeSubject('lower-tf:session')).toBe('lower-tf:session')
    expect(causeSubject('a sentence with spaces')).toBe(null)
    expect(causeSubject('"quoted"')).toBe(null)
    expect(causeSubject('x'.repeat(200))).toBe(null)
    expect(causeSubject(null)).toBe(null)
  })

  it('a timeframe this engine cannot resample: request:tf-unservable, the timeframe the subject', () => {
    const r = requestRefusal(v6('plot(request.security(syminfo.tickerid, "2D", close))'))
    expect(r).toBeTruthy()
    expect(r.cause).toBe('request:tf-unservable')
    expect(r.subject).toBe('2D')
  })

  it('a computed timeframe: request:tf-computed', () => {
    const r = requestRefusal(v6('tf = timeframe.isdaily ? "W" : str.tostring(close)\nplot(request.security(syminfo.tickerid, tf, close))'))
    expect(r).toBeTruthy()
    expect(r.cause).toBe('request:tf-computed')
    expect(r.cause).not.toBe('request:declined')
  })

  it('a v4 bare security() the door declines names why, as request.security does', () => {
    const v4 = (body) => `//@version=4\nstudy("t")\n${body}\n`
    const tf = requestRefusal(v4('plot(security(tickerid, "2D", close))'))
    expect(tf).toBeTruthy()
    expect(tf.cause).toBe('request:tf-unservable')
    expect(tf.subject).toBe('2D')
    const foreign = requestRefusal(v4('plot(security("QUANDL:CFTC/X", "D", close))'))
    expect(foreign.cause).toBe('request:symbol-unservable')
    const computed = requestRefusal(v4('s = close > open ? "SPY" : "QQQ"\nplot(security(s, "D", close))'))
    expect(computed.cause).toBe('request:symbol-computed')
    expect(computed.subject).toBe('s')
  })

  it('a request.* data call: request:data-unservable, the call the subject', () => {
    const r = requestRefusal(v6('plot(request.economic("US", "GDP"))'))
    expect(r).toBeTruthy()
    expect(r.cause).toBe('request:data-unservable')
    expect(r.subject).toBe('request.economic')
  })

  it('a declaration timeframe: request:declaration-tf', () => {
    const r = requestRefusal('//@version=6\nindicator("t", timeframe = "W")\nplot(close)\n')
    expect(r).toBeTruthy()
    expect(r.cause).toBe('request:declaration-tf')
    expect(r.subject).toBe('indicator')
  })

  it('withCause sanitises its subject, and causeOf falls back to guard and token', () => {
    const e = new PineRefusal('pine:x', 'm', { token: 'abc' }).withCause('pine:x-why', 'two words')
    expect(e.cause).toBe('pine:x-why')
    expect(e.subject).toBe(null)
    expect(causeOf({ guard: 'pine:state', token: 'myVar', message: 'long prose' })).toEqual({ cause: 'pine:state', subject: 'myVar' })
    expect(causeOf({ guard: 'pine:state', token: 'not an id', message: 'x' })).toEqual({ cause: 'pine:state', subject: null })
    expect(causeOf({ guard: 'pine:request', cause: 'request:tf-unservable', subject: '2D', token: 'request.security' }))
      .toEqual({ cause: 'request:tf-unservable', subject: '2D' })
  })

  it('a dropped text records a structured drop cause, identifiers only', () => {
    const out = translatePine(v6([
      'var t = table.new(position.top_right, 1, 1)',
      'if barstate.islast',
      '    table.cell(t, 0, 0, str.format_time(time, "yyyy", syminfo.timezone))',
    ].join('\n')))
    const diag = (out.objectDiagnostics || {})
    const causes = dropCausesOf(diag)
    for (const c of causes) {
      expect(Object.keys(c).sort()).toEqual(['cause', 'guard', 'line', 'op', 'subject'])
      for (const k of ['op', 'guard', 'cause', 'subject']) if (c[k] != null) expect(c[k]).toMatch(/^[A-Za-z0-9_][\w.:-]*$/)
    }
    expect(diag.droppedOps || 0).toBeGreaterThan(0)
    expect(causes.length).toBeGreaterThan(0)
    expect(causes.some((c) => c.op === "cell:text")).toBe(true)
  })

  it('dropCausesOf re-cuts every field to an identifier', () => {
    expect(dropCausesOf({ dropCauses: [{ op: 'create:label', line: 3, guard: 'pine:text-value', cause: 'text-value:call', subject: 'a b' }] }))
      .toEqual([{ op: 'create:label', line: 3, guard: 'pine:text-value', cause: 'text-value:call', subject: null }])
    expect(dropCausesOf(undefined)).toEqual([])
  })
})
