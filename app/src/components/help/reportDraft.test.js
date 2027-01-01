// The report panel's drafts (Release 2 spec B3): per kind, in memory only; the token each send carries; a send that
// outlives the panel that started it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SIGNED_OUT_EVENT, carryDraft, clearDraft, getDraft, newToken, resetDrafts, seenReceipt, sendInFlight, setDraft, setReplyDraft, startSend,
  startText, tokenFor, unseenReceipt,
} from './reportDraft'
import { reloadHolds } from '../../lib/reloadHolds'
import { createPictureKeeper, openKeepers } from './pictureKeeper'
import { addBox, emptyBoxes } from './pictureBoxes'

beforeEach(() => { resetDrafts() })
afterEach(() => { resetDrafts() })

/** A promise and the two ways to end it. */
function held() {
  let answer, fail
  const promise = new Promise((res, rej) => { answer = res; fail = rej })
  return { promise, answer, fail }
}

describe('newToken', () => {
  it('is 32 characters the server accepts (16 to 64 of A-Z a-z 0-9 _ -), and never the same twice', () => {
    const seen = new Set()
    for (let i = 0; i < 200; i += 1) {
      const t = newToken()
      expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/)
      seen.add(t)
    }
    expect(seen.size).toBe(200)
  })

  it('still gives a valid token where the browser has no crypto', () => {
    vi.stubGlobal('crypto', undefined)
    try { expect(newToken()).toMatch(/^[A-Za-z0-9_-]{32}$/) } finally { vi.unstubAllGlobals() }
  })
})

// (2027-01-01) In memory only, the panel open or closed: the page must not reload itself over them (lib/quietReload.js).
describe('the page does not reload itself', () => {
  const HELD = ['a report not sent yet']
  it('over words nobody has sent, in the report or in a reply; over what a panel was only opened with it may', () => {
    expect(reloadHolds()).toEqual([])
    setDraft('problem', 'The chart froze')
    expect(reloadHolds()).toEqual(HELD)
    clearDraft('problem')
    setReplyDraft(7, 'It was NVDA')
    expect(reloadHolds()).toEqual(HELD)
    setReplyDraft(7, '')
    expect(reloadHolds()).toEqual([])
    carryDraft('problem', 'idea', 'From Discord report 1043: ')
    expect([getDraft('idea').text, reloadHolds()]).toEqual(['From Discord report 1043: ', []])
  })
  it('while a report is on its way, and after one that did not go', async () => {
    for (const [result, after] of [[{ receipt: { no: 1 } }, []], [{ line: 'no' }, HELD]]) {
      const { promise, answer } = held()
      setDraft('problem', 'The chart froze')
      const sent = startSend('problem', () => promise)
      expect(reloadHolds()).toEqual(HELD)
      answer(result); await sent
      expect(reloadHolds()).toEqual(after)
      resetDrafts()
    }
  })
  it('while one is on its way whose words are gone from the box already', async () => {
    const { promise, answer } = held()
    setDraft('problem', 'The chart froze')
    const sent = startSend('problem', () => promise)
    clearDraft('problem')
    expect(reloadHolds()).toEqual(HELD)
    answer({ receipt: { no: 1 } }); await sent
    expect(reloadHolds()).toEqual([])
    resetDrafts()
  })
})

describe('drafts', () => {
  it('a kind nobody wrote in has no draft', () => {
    expect(getDraft('problem')).toBeNull()
  })

  it('keeps the words per kind', () => {
    setDraft('problem', 'The chart froze')
    setDraft('idea', 'A dark print view')
    expect(getDraft('problem').text).toBe('The chart froze')
    expect(getDraft('idea').text).toBe('A dark print view')
    expect(getDraft('question')).toBeNull()
  })

  it('clearing one kind leaves the others', () => {
    setDraft('problem', 'p')
    setDraft('idea', 'i')
    clearDraft('problem')
    expect(getDraft('problem')).toBeNull()
    expect(getDraft('idea').text).toBe('i')
  })

  it('resetDrafts drops every kind (another member on the page)', () => {
    setDraft('problem', 'p')
    setDraft('idea', 'i')
    setDraft('question', 'q')
    resetDrafts()
    for (const kind of ['problem', 'idea', 'question']) expect(getDraft(kind)).toBeNull()
  })

  it('a caller cannot change a draft through what getDraft handed out', () => {
    setDraft('problem', 'mine')
    getDraft('problem').text = 'changed'
    expect(getDraft('problem').text).toBe('mine')
  })

  it('writes nothing to storage, whatever is done with a draft', async () => {
    const local = vi.spyOn(Storage.prototype, 'setItem')
    setDraft('problem', 'a position of 400 shares')
    tokenFor('problem', 'a position of 400 shares')
    await startSend('problem', async () => ({ receipt: { kind: 'problem', no: 7, words: 'a position of 400 shares' } }))
    setDraft('idea', 'x')
    await startSend('idea', async () => ({ line: 'no' }))
    clearDraft('problem')
    resetDrafts()
    expect(local).not.toHaveBeenCalled()
    local.mockRestore()
  })
})

describe('⛔ tokenFor: a token stands for one exact text', () => {
  it('the same words carry the same token, send after send (a retry is the same report)', () => {
    const first = tokenFor('problem', 'The chart froze')
    expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(tokenFor('problem', 'The chart froze')).toBe(first)
    expect(tokenFor('problem', 'The chart froze')).toBe(first)
  })

  it('any other words carry another token, down to one space', () => {
    const first = tokenFor('problem', 'The chart froze')
    const edited = tokenFor('problem', 'The chart froze at 9:31')
    expect(edited).not.toBe(first)
    expect(tokenFor('problem', 'The chart froze ')).not.toBe(first)
    expect(tokenFor('problem', 'the chart froze')).not.toBe(first)
    // and each of those keeps its own
    expect(tokenFor('problem', 'The chart froze at 9:31')).toBe(edited)
  })

  it('words changed and then changed back carry the token they first went out with', () => {
    const first = tokenFor('problem', 'The chart froze')
    tokenFor('problem', 'The chart froze again')
    expect(tokenFor('problem', 'The chart froze')).toBe(first)
  })

  it('typing mints nothing, and a draft hands out no token', () => {
    setDraft('problem', 'a')
    setDraft('problem', 'ab')
    expect(getDraft('problem')).toEqual({ text: 'ab', line: '' })
    const t = tokenFor('problem', 'ab')
    setDraft('problem', 'abc')
    setDraft('problem', 'ab')
    expect(tokenFor('problem', 'ab')).toBe(t)
  })

  it('each kind has its own', () => {
    expect(tokenFor('idea', 'same words')).not.toBe(tokenFor('problem', 'same words'))
  })

  it('a sent report takes its tokens with it: the same words again are a new report', () => {
    const first = tokenFor('problem', 'first report')
    clearDraft('problem')
    expect(tokenFor('problem', 'first report')).not.toBe(first)
  })

  it('keeps the tokens of the last 16 attempts of one draft', () => {
    const first = tokenFor('problem', 'attempt 0')
    for (let i = 1; i <= 15; i += 1) tokenFor('problem', `attempt ${i}`)
    expect(tokenFor('problem', 'attempt 0')).toBe(first)        // 16 kept
    tokenFor('problem', 'attempt 16')                           // the oldest goes
    expect(tokenFor('problem', 'attempt 0')).not.toBe(first)
  })
})

describe('⛔ startSend: a send outlives the panel that started it', () => {
  const receipt = { kind: 'problem', no: 1042, words: 'The chart froze' }

  it('the request leaves on the press, not a tick later', () => {
    const run = vi.fn(() => new Promise(() => {}))
    startSend('problem', run)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('while it is out, the kind has that one send; once answered, none', async () => {
    const h = held()
    setDraft('problem', 'The chart froze')
    const flight = startSend('problem', () => h.promise)
    expect(sendInFlight('problem')).toBe(flight)
    expect(sendInFlight('idea')).toBeNull()
    h.answer({ receipt })
    await flight
    expect(sendInFlight('problem')).toBeNull()
  })

  it('one that worked clears the draft and keeps its receipt until a panel has shown it', async () => {
    setDraft('problem', 'The chart froze')
    expect(unseenReceipt()).toBeNull()
    const result = await startSend('problem', async () => ({ receipt }))
    expect(result).toEqual({ receipt })
    expect(getDraft('problem')).toBeNull()
    expect(unseenReceipt()).toBe(receipt)
    expect(unseenReceipt()).toBe(receipt)          // reading it leaves it there
    seenReceipt(receipt)
    expect(unseenReceipt()).toBeNull()
  })

  it('receipts wait oldest first, and showing one leaves the other', async () => {
    const second = { kind: 'idea', no: 1043, words: 'A dark print view' }
    await startSend('problem', async () => ({ receipt }))
    await startSend('idea', async () => ({ receipt: second }))
    expect(unseenReceipt()).toBe(receipt)
    seenReceipt(receipt)
    expect(unseenReceipt()).toBe(second)
  })

  it('one that failed keeps the words, with why, and keeps no receipt', async () => {
    setDraft('problem', 'The chart froze')
    const result = await startSend('problem', async () => ({ line: 'It did not send.' }))
    expect(result).toEqual({ line: 'It did not send.' })
    expect(getDraft('problem')).toEqual({ text: 'The chart froze', line: 'It did not send.' })
    expect(unseenReceipt()).toBeNull()
  })

  it('the next send of the kind forgets why the last one failed', async () => {
    setDraft('problem', 'The chart froze')
    await startSend('problem', async () => ({ line: 'It did not send.' }))
    const h = held()
    const flight = startSend('problem', () => h.promise)
    expect(getDraft('problem').line).toBe('')
    h.answer({ line: 'Again.' })
    await flight
    expect(getDraft('problem').line).toBe('Again.')
  })

  it('a send that rejects, or throws on the press, is a failed send: the words stay and nothing is left unhandled', async () => {
    setDraft('problem', 'The chart froze')
    await expect(startSend('problem', () => Promise.reject(new Error('offline')))).resolves.toEqual({ line: '' })
    await expect(startSend('problem', () => { throw new Error('bad') })).resolves.toEqual({ line: '' })
    expect(getDraft('problem').text).toBe('The chart froze')
    expect(sendInFlight('problem')).toBeNull()
  })

  it('⛔ another member takes the page while it is out: its answer is kept for nobody', async () => {
    const h = held()
    setDraft('problem', 'The chart froze')
    const flight = startSend('problem', () => h.promise)
    resetDrafts()
    expect(sendInFlight('problem')).toBeNull()
    setDraft('problem', 'the next member writes this')
    h.answer({ receipt })
    await expect(flight).resolves.toEqual({})
    expect(unseenReceipt()).toBeNull()                                   // the last member's receipt is not shown
    expect(getDraft('problem').text).toBe('the next member writes this')  // and their own draft is not cleared by it
  })
})

describe('⛔ the picture an open panel holds goes with the drafts', () => {
  const PIC = { blob: new Blob(['picture'], { type: 'image/webp' }), width: 1440, height: 900, source: 'page', hidden: true, auto: true }
  /** An open panel's keeper holding a marked picture, with a capture on its way. */
  function openPanel() {
    const keeper = createPictureKeeper()
    keeper.attach()
    keeper.set({ pic: PIC, why: 'attached', boxes: addBox(emptyBoxes(), 'hide', { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }) })
    expect(keeper.get().boxes.boxes).toHaveLength(1)
    keeper.run = { ctrl: new AbortController(), kind: 'page', auto: true }
    return keeper
  }

  it('another member on the page (resetDrafts): the picture, its boxes and the capture on its way are dropped from memory', () => {
    const keeper = openPanel()
    const flight = keeper.run
    try {
      resetDrafts()
      expect(keeper.get().pic).toBeNull()
      expect(keeper.get().boxes).toEqual(emptyBoxes())
      expect(keeper.get().drops).toBe(1)
      expect(flight.ctrl.signal.aborted).toBe(true)
      expect(keeper.run).toBeNull()
      expect(keeper.touched).toBe(true)          // and nothing is taken by itself for whoever is here now
    } finally { keeper.release() }
    expect(openKeepers()).toBe(0)
  })

  it('a sign-out does the same', () => {
    const keeper = openPanel()
    try {
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
      expect(keeper.get().pic).toBeNull()
      expect(keeper.get().drops).toBe(1)
    } finally { keeper.release() }
  })
})

describe('⛔ sign-out', () => {
  it('the event a sign-out fires drops every draft, every receipt and every send still out', async () => {
    expect(SIGNED_OUT_EVENT).toBe('uct:signed-out')
    setDraft('problem', 'p')
    setDraft('idea', 'i')
    await startSend('question', async () => ({ receipt: { kind: 'question', no: 9, words: 'q' } }))
    startSend('idea', () => new Promise(() => {}))
    expect(unseenReceipt()).not.toBeNull()
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    for (const kind of ['problem', 'idea', 'question']) expect(getDraft(kind)).toBeNull()
    expect(unseenReceipt()).toBeNull()
    expect(sendInFlight('idea')).toBeNull()
  })
})

describe('startText: what the box holds when the panel opens', () => {
  it('no draft: the prefill, or nothing', () => {
    resetDrafts()
    expect(startText('problem', 'From Discord report 1043: ')).toBe('From Discord report 1043: ')
    expect(startText('problem', '')).toBe('')
    expect(startText('problem', undefined)).toBe('')
    expect(startText('problem', 42)).toBe('')
  })
  it('a draft and no prefill: the draft', () => {
    resetDrafts()
    setDraft('idea', 'A dark print view')
    expect(startText('idea', '')).toBe('A dark print view')
    expect(startText('idea', undefined)).toBe('A dark print view')
  })
  it('a draft written under the SAME prefill comes back as written, even with the prefill taken out', () => {
    resetDrafts()
    setDraft('question', 'My own question', 'How do I add an alert?')
    expect(startText('question', 'How do I add an alert?')).toBe('My own question')
  })
  it('a draft that already begins with the prefill is not given it twice', () => {
    resetDrafts()
    setDraft('problem', 'From Discord report 1043: the first bar is missing')
    expect(startText('problem', 'From Discord report 1043: ')).toBe('From Discord report 1043: the first bar is missing')
  })
  it('a draft written under another prefill, or none: this prefill leads and the draft follows, whole', () => {
    resetDrafts()
    setDraft('problem', 'From Discord report 1043: the first bar is missing', 'From Discord report 1043: ')
    expect(startText('problem', 'From Discord report 1047: ')).toBe('From Discord report 1047:\n\nFrom Discord report 1043: the first bar is missing')
    resetDrafts()
    setDraft('problem', 'The legend covers the price')
    expect(startText('problem', 'What went wrong: ')).toBe('What went wrong:\n\nThe legend covers the price')
  })
  it('one kind\'s draft never reaches another kind', () => {
    resetDrafts()
    setDraft('problem', 'The chart froze', '')
    expect(startText('idea', 'An idea: ')).toBe('An idea: ')
  })
  it('setDraft with no prefill given leaves the remembered one alone; the draft\'s shape is unchanged', () => {
    resetDrafts()
    setDraft('problem', 'one', 'P: ')
    setDraft('problem', 'two')
    expect(startText('problem', 'P: ')).toBe('two')
    expect(getDraft('problem')).toEqual({ text: 'two', line: '' })
  })
})
