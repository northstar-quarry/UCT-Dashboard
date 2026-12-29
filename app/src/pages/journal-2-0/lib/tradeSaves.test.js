// A trade's changes until the server has them (lib/tradeSaves.js), over a small stand-in for SWR's store and a server that answers when told.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLine, LONGEST } from './inLine'
import { forgetTradeSaves, noteOnItsWay, saveTrade, saveTradeNote, tradeUrl, unsentNote, withOpenChanges } from './tradeSaves'

let store, asked
const write = (key, change, opts) => { if (change === undefined) asked.reread.push(key(tradeUrl('t1')) && 'the Journal'); else store.set(key, typeof change === 'function' ? change(store.get(key)) : change); return opts }
const trade = (id) => store.get(tradeUrl(id)).trade
const settle = () => new Promise((r) => { setTimeout(r, 0) })
/** The oldest request still open is answered: with the trade as the server has it after that change, or with an error. */
const answer = async (ok = true) => {
  const { url, body, done } = asked.open.shift()
  if (ok) asked.server[url] = { ...asked.server[url], ...body }
  done(ok ? { ok: true, json: async () => ({ ...asked.server[url] }) } : { ok: false, status: 500, json: async () => ({}) })
  await settle()
}

beforeEach(() => {
  forgetTradeSaves()
  const first = { id: 't1', setup: 'VCP', notes: 'old', mistakeTags: [], rMultiple: 1 }
  store = new Map([[tradeUrl('t1'), { trade: first, brokerActivities: [7] }], [tradeUrl('t2'), { trade: { id: 't2', setup: 'Flag', notes: 'its own' } }]])
  asked = { open: [], reread: [], server: { [tradeUrl('t1')]: { ...first } } }
  globalThis.fetch = vi.fn((url, init) => (init.method
    ? new Promise((done) => { asked.open.push({ url, body: JSON.parse(init.body), done, init }) })
    : Promise.resolve({ ok: true, json: async () => ({ trade: { ...asked.server[url] } }) })))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('a setup, a stop, the tags', () => {
  it('stand at once and are then as the server worked them out, on the trade they were for', async () => {
    const saved = saveTrade('t1', { setup: 'Flag' }, write)
    expect(trade('t1')).toMatchObject({ setup: 'Flag', rMultiple: 1 })
    asked.server[tradeUrl('t1')].rMultiple = 2
    await answer()
    expect(await saved).toBe(true)
    expect(asked.reread).toEqual(['the Journal'])      // the log and the boards count it too
    expect(trade('t1')).toMatchObject({ setup: 'Flag', rMultiple: 2 })
    expect(store.get(tradeUrl('t1')).brokerActivities).toEqual([7])
    expect(trade('t2')).toEqual({ id: 't2', setup: 'Flag', notes: 'its own' })
  })
  it('two tags pressed one after the other: the answer to the first does not take the second back, and they reach the server in order', async () => {
    saveTrade('t1', { mistakeTags: ['late'] }, write)
    saveTrade('t1', { mistakeTags: ['late', 'fomo'] }, write)
    expect(asked.open).toHaveLength(1)                 // the second waits for the first
    await answer()
    expect(trade('t1').mistakeTags).toEqual(['late', 'fomo'])
    expect(asked.open.map((x) => x.body)).toEqual([{ mistakeTags: ['late', 'fomo'] }])
    expect(asked.reread).toEqual([])                   // not while another change is on its way
    await answer()
    expect(trade('t1').mistakeTags).toEqual(['late', 'fomo'])
  })
  it('one that was not saved is off the page again, and what came after it stays', async () => {
    const [first, second] = [saveTrade('t1', { setup: 'Flag' }, write), saveTrade('t1', { mistakeTags: ['late'] }, write)]
    await answer(false)
    expect(await first).toBe(false)
    expect(trade('t1')).toMatchObject({ setup: 'VCP', mistakeTags: ['late'] })
    expect(asked.reread).toEqual([])                   // not while another change is on its way
    await answer(false)
    expect(await second).toBe(false)
    expect(trade('t1')).toMatchObject({ setup: 'VCP', mistakeTags: [], notes: 'old' })
    expect(asked.reread).toEqual(['the Journal'])
  })
})

describe('a read of the trade that is older than a change made since', () => {
  it('does not take that change off the page', async () => {
    saveTrade('t1', { mistakeTags: ['late'] }, write)
    saveTrade('t1', { mistakeTags: ['late', 'fomo'] }, write)
    await answer()
    store.set(tradeUrl('t1'), { trade: { ...asked.server[tradeUrl('t1')] } })      // read before the second one arrived there
    expect(trade('t1').mistakeTags).toEqual(['late'])
    expect(withOpenChanges('t1', trade('t1')).mistakeTags).toEqual(['late', 'fomo'])
    await answer(false)
    expect(withOpenChanges('t1', trade('t1')).mistakeTags).toEqual(['late'])       // not saved: off the page
    expect([withOpenChanges('t1', null), withOpenChanges('t2', trade('t2'))]).toEqual([null, trade('t2')])
  })
})

describe('the page is left while something still waits', () => {
  const leave = (event = 'visibilitychange', state = 'hidden') => {
    const now = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
    ;(event === 'pagehide' ? window : document).dispatchEvent(new Event(event, { bubbles: true }))
    now.mockRestore()
  }
  it.each(['visibilitychange', 'pagehide'])('%s: all of it goes at once, in order, in a way the browser finishes after the tab is closed', async (event) => {
    saveTrade('t1', { setup: 'Flag' }, write)
    saveTrade('t1', { mistakeTags: ['late'] }, write)
    saveTradeNote('t1', 'new words', write, 'old')
    expect(asked.open).toHaveLength(1)
    leave(event)
    await settle()
    expect(asked.open.map((x) => x.body)).toEqual([{ setup: 'Flag' }, { mistakeTags: ['late'] }, { notes: 'new words' }])
    expect(asked.open.every((x) => x.init.keepalive)).toBe(true)
  })
  it('and nothing goes early while it is only looked at again', async () => {
    saveTrade('t1', { setup: 'Flag' }, write)
    saveTrade('t1', { mistakeTags: ['late'] }, write)
    leave('visibilitychange', 'visible')
    await settle()
    expect(asked.open).toHaveLength(1)
  })
  it('a note longer than a browser finishes for a closed page is sent the usual way', () => {
    saveTradeNote('t1', 'x'.repeat(20000), write, 'old')
    expect(asked.open[0].init.keepalive).toBe(false)
  })
})

describe('the note', () => {
  it('stays here until the server has it, and is on the page\'s own copy of the trade from then on', async () => {
    const saved = saveTradeNote('t1', 'new words', write)
    expect(unsentNote('t1')).toBe('new words')
    expect(trade('t1').notes).toBe('old')              // not shown as stored before it is
    await answer()
    expect(await saved).toBe(true)
    expect([unsentNote('t1'), trade('t1').notes]).toEqual([null, 'new words'])
    expect(asked.reread).toEqual(['the Journal'])      // the log shows it
  })
  it('that did not get through is still here, and can be sent again', async () => {
    const saved = saveTradeNote('t1', 'new words', write, 'old')
    await answer(false)
    expect(await saved).toBe(false)
    expect([unsentNote('t1'), trade('t1').notes]).toEqual(['new words', 'old'])
    saveTradeNote('t1', 'new words', write, 'old')
    await settle(); await answer()                     // it looks first whether the note was changed since
    expect([unsentNote('t1'), trade('t1').notes]).toEqual([null, 'new words'])
  })
  it('sent again later, it does not go over what was written on another device since: both are kept, and that is said', async () => {
    saveTradeNote('t1', 'mine', write, 'old')
    await answer(false)
    asked.server[tradeUrl('t1')].notes = 'from the phone'
    const again = saveTradeNote('t1', 'mine', write, 'old')
    await settle(); await answer()
    expect(await again).toBe('both')
    expect(asked.server[tradeUrl('t1')].notes).toBe('from the phone\n\nmine')
    expect([unsentNote('t1'), trade('t1').notes]).toEqual([null, 'from the phone\n\nmine'])
  })
  it('a version of its own that arrived though its answer was lost is not taken for somebody else\'s', async () => {
    saveTradeNote('t1', 'mine', write, 'old')
    asked.server[tradeUrl('t1')].notes = 'mine'
    await answer(false)
    const again = saveTradeNote('t1', 'mine, longer', write, 'old')
    await settle(); await answer()
    expect(await again).toBe(true)
    expect(asked.server[tradeUrl('t1')].notes).toBe('mine, longer')
  })
  it('is known as on its way until it is answered, saved or not', async () => {
    saveTradeNote('t1', 'mine', write, 'old')
    expect([noteOnItsWay('t1'), unsentNote('t1')]).toEqual([true, 'mine'])
    await answer(false)
    expect([noteOnItsWay('t1'), unsentNote('t1')]).toEqual([false, 'mine'])
  })
  it('emptied while a note from another device came in between: that one stays, without two empty lines under it', async () => {
    saveTradeNote('t1', 'mine', write, 'old')
    await answer(false)
    asked.server[tradeUrl('t1')].notes = 'from the phone'
    saveTradeNote('t1', '', write, 'old')
    await settle(); await answer()
    expect(asked.server[tradeUrl('t1')].notes).toBe('from the phone')
  })
  it('the same words are not sent twice, and of several versions the last one stays', async () => {
    const once = saveTradeNote('t1', 'a', write)
    expect(saveTradeNote('t1', 'a', write)).toBe(once)
    saveTradeNote('t1', 'a b', write)
    saveTradeNote('t1', 'a b c', write)
    await answer(); await answer()
    expect(asked.open).toEqual([])                     // the one in the middle was overtaken: it was never sent
    expect(asked.server[tradeUrl('t1')].notes).toBe('a b c')
    expect([unsentNote('t1'), trade('t1').notes]).toEqual([null, 'a b c'])
  })
  it('its answer does not take back a tag pressed meanwhile', async () => {
    saveTradeNote('t1', 'new words', write)
    saveTrade('t1', { mistakeTags: ['late'] }, write)
    await answer()
    expect(trade('t1')).toMatchObject({ notes: 'new words', mistakeTags: ['late'] })
    await answer(false)
    expect(trade('t1')).toMatchObject({ notes: 'new words', mistakeTags: [] })
  })
})

describe('one thing after the other', () => {
  it('a job runs at once, the next one when it has ended, however it ended; another thing does not wait', async () => {
    const line = createLine(), ran = []
    let end
    const first = line('a', () => { ran.push('a1'); return new Promise((_, no) => { end = no }) })
    const second = line('a', async () => { ran.push('a2'); return 2 })
    line('b', async () => { ran.push('b1') })
    expect(ran).toEqual(['a1', 'b1'])
    end(new Error('no'))
    await expect(first).rejects.toThrow('no')
    expect(await second).toBe(2)
    expect(ran).toEqual(['a1', 'b1', 'a2'])
    line('a', async () => { ran.push('a3') })
    expect(ran.at(-1)).toBe('a3')                      // nothing is left in line
  })
  it('an answer that never comes does not hold up the rest for good', async () => {
    vi.useFakeTimers()
    try {
      const line = createLine(), ran = []
      line('a', () => new Promise(() => {}))
      line('a', async () => { ran.push('a2') })
      await vi.advanceTimersByTimeAsync(LONGEST - 1)
      expect(ran).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(ran).toEqual(['a2'])
    } finally { vi.useRealTimers() }
  })
})
