// The owner's half-written replies, kept on this device (supportDrafts.js): what is kept, whose it is, and when it goes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  DRAFTS_KEY, MAX_DRAFTS, MAX_DRAFT_CHARS, SIGNED_OUT_EVENT, clearAllDrafts, clearDraft, draftIds, readDraft, saveDraft, useDraftIds,
} from './supportDrafts'
import { SIGNED_OUT_EVENT as REPORT_SIGNED_OUT } from '../help/reportDraft'

const OWNER = 'owner-1'
const stored = () => JSON.parse(localStorage.getItem(DRAFTS_KEY))
const storedNames = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))

beforeEach(() => { localStorage.clear() })
afterEach(() => { vi.restoreAllMocks() })

describe('a draft is kept per conversation', () => {
  it('the words, whether it is a reply or a note, and the Close as choice come back', () => {
    expect(saveDraft(OWNER, 't1', { text: 'Half a reply', mode: 'reply', outcome: 'answered' })).toBe(true)
    saveDraft(OWNER, 't2', { text: 'A note to self', mode: 'note', outcome: '' })
    expect(readDraft(OWNER, 't1')).toEqual({ text: 'Half a reply', mode: 'reply', outcome: 'answered' })
    expect(readDraft(OWNER, 't2')).toEqual({ text: 'A note to self', mode: 'note', outcome: '' })
    expect(readDraft(OWNER, 't3')).toBeNull()
    expect(draftIds(OWNER).sort()).toEqual(['t1', 't2'])
  })

  it('it is one key, and it holds his own words and nothing else', () => {
    saveDraft(OWNER, 't1', { text: 'Half a reply', mode: 'reply', outcome: '', email: 'm@local.dev', messages: ['theirs'], picture: 'x' })
    expect(storedNames()).toEqual([DRAFTS_KEY])
    expect(DRAFTS_KEY).toBe('uct.admin.supportDrafts.v1')
    const store = stored()
    expect(Object.keys(store).sort()).toEqual(['drafts', 'owner'])
    expect(Object.keys(store.drafts.t1).sort()).toEqual(['at', 'mode', 'outcome', 'text'])
  })

  it('a box with no words in it is no draft: saving one clears what was kept', () => {
    saveDraft(OWNER, 't1', { text: 'Half a reply', mode: 'reply', outcome: 'fixed' })
    expect(saveDraft(OWNER, 't1', { text: '   ', mode: 'reply', outcome: 'fixed' })).toBe(false)
    expect(readDraft(OWNER, 't1')).toBeNull()
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()      // the last draft gone: the key goes too
  })

  it('a mode or an outcome it does not know is read as a plain reply, left open', () => {
    saveDraft(OWNER, 't1', { text: 'Words', mode: 'shout', outcome: 'deleted' })
    expect(readDraft(OWNER, 't1')).toEqual({ text: 'Words', mode: 'reply', outcome: '' })
  })

  it('a very long draft is cut, and only the newest ' + MAX_DRAFTS + ' are kept', () => {
    saveDraft(OWNER, 'long', { text: 'x'.repeat(MAX_DRAFT_CHARS + 50), mode: 'reply', outcome: '' })
    expect(readDraft(OWNER, 'long').text).toHaveLength(MAX_DRAFT_CHARS)
    localStorage.clear()
    let clock = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1))
    for (let i = 0; i < MAX_DRAFTS + 3; i += 1) saveDraft(OWNER, 'c' + i, { text: 'draft ' + i, mode: 'reply', outcome: '' })
    const ids = draftIds(OWNER)
    expect(ids).toHaveLength(MAX_DRAFTS)
    expect(ids).not.toContain('c0')
    expect(ids).not.toContain('c2')
    expect(ids).toContain('c3')
    expect(ids).toContain('c' + (MAX_DRAFTS + 2))
  })

  it('an id that cannot be a conversation is not stored, and a name every object has is not a draft', () => {
    expect(saveDraft(OWNER, '../x y', { text: 'Words', mode: 'reply', outcome: '' })).toBe(false)
    expect(saveDraft(OWNER, '', { text: 'Words', mode: 'reply', outcome: '' })).toBe(false)
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
    expect(readDraft(OWNER, 'constructor')).toBeNull()
    expect(readDraft(OWNER, 'toString')).toBeNull()
  })
})

describe('whose drafts they are', () => {
  it('with nobody signed in nothing is kept and nothing is read', () => {
    expect(saveDraft(null, 't1', { text: 'Words', mode: 'reply', outcome: '' })).toBe(false)
    expect(saveDraft('', 't1', { text: 'Words', mode: 'reply', outcome: '' })).toBe(false)
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
    saveDraft(OWNER, 't1', { text: 'Words', mode: 'reply', outcome: '' })
    expect(readDraft(null, 't1')).toBeNull()
    expect(draftIds(undefined)).toEqual([])
    expect(readDraft(OWNER, 't1')).not.toBeNull()            // and reading as nobody removed nothing
  })

  it('another account never reads them: its first read removes them', () => {
    saveDraft(OWNER, 't1', { text: 'For the first admin only', mode: 'reply', outcome: '' })
    expect(readDraft('owner-2', 't1')).toBeNull()
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
    expect(readDraft(OWNER, 't1')).toBeNull()                // gone for good, not hidden
  })

  it('another account that writes starts its own store', () => {
    saveDraft(OWNER, 't1', { text: 'First admin', mode: 'reply', outcome: '' })
    saveDraft('owner-2', 't9', { text: 'Second admin', mode: 'note', outcome: '' })
    expect(stored().owner).toBe('owner-2')
    expect(Object.keys(stored().drafts)).toEqual(['t9'])
  })

  it('a numeric id names the same account as its text', () => {
    saveDraft(42, 't1', { text: 'Words', mode: 'reply', outcome: '' })
    expect(readDraft('42', 't1')).toEqual({ text: 'Words', mode: 'reply', outcome: '' })
  })
})

describe('when a draft goes', () => {
  it('sent: that conversation alone', () => {
    saveDraft(OWNER, 't1', { text: 'One', mode: 'reply', outcome: '' })
    saveDraft(OWNER, 't2', { text: 'Two', mode: 'reply', outcome: '' })
    clearDraft(OWNER, 't1')
    expect(draftIds(OWNER)).toEqual(['t2'])
    clearDraft(OWNER, 'never-there')                          // nothing to clear is not an error
    expect(draftIds(OWNER)).toEqual(['t2'])
  })

  it('signed out: every one, on the event the app fires as someone signs out', () => {
    expect(SIGNED_OUT_EVENT).toBe('uct:signed-out')
    expect(SIGNED_OUT_EVENT).toBe(REPORT_SIGNED_OUT)          // the one name: the Help panel's draft goes on it too
    saveDraft(OWNER, 't1', { text: 'One', mode: 'reply', outcome: '' })
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
    expect(readDraft(OWNER, 't1')).toBeNull()
  })

  it('clearAllDrafts leaves the rest of this device alone', () => {
    localStorage.setItem('another.setting', 'kept')
    saveDraft(OWNER, 't1', { text: 'One', mode: 'reply', outcome: '' })
    clearAllDrafts()
    expect(storedNames()).toEqual(['another.setting'])
  })
})

describe('a device that will not keep things', () => {
  it('what is stored is not a store: read as no drafts', () => {
    for (const junk of ['not json', '[]', '{"owner":"owner-1"}', '{"owner":"owner-1","drafts":[]}', 'null']) {
      localStorage.setItem(DRAFTS_KEY, junk)
      expect(readDraft(OWNER, 't1')).toBeNull()
      expect(draftIds(OWNER)).toEqual([])
    }
  })

  it('a blocked or full store never throws: the words just are not kept', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => saveDraft(OWNER, 't1', { text: 'Words', mode: 'reply', outcome: '' })).not.toThrow()
    expect(() => readDraft(OWNER, 't1')).not.toThrow()
    expect(() => clearDraft(OWNER, 't1')).not.toThrow()
    expect(() => clearAllDrafts()).not.toThrow()
    expect(readDraft(OWNER, 't1')).toBeNull()
  })
})

describe('useDraftIds: which rows carry "Draft"', () => {
  it('follows drafts as they are kept and cleared', () => {
    const { result } = renderHook(() => useDraftIds(OWNER))
    expect([...result.current]).toEqual([])
    act(() => { saveDraft(OWNER, 't1', { text: 'One', mode: 'reply', outcome: '' }) })
    expect([...result.current]).toEqual(['t1'])
    act(() => { saveDraft(OWNER, 't2', { text: 'Two', mode: 'note', outcome: '' }) })
    expect([...result.current].sort()).toEqual(['t1', 't2'])
    act(() => { clearDraft(OWNER, 't1') })
    expect([...result.current]).toEqual(['t2'])
    act(() => { window.dispatchEvent(new Event(SIGNED_OUT_EVENT)) })
    expect([...result.current]).toEqual([])
  })

  it('is not drawn again for every letter typed into a draft that is already kept', () => {
    let draws = 0
    renderHook(() => { draws += 1; return useDraftIds(OWNER) })
    act(() => { saveDraft(OWNER, 't1', { text: 'O', mode: 'reply', outcome: '' }) })
    const after = draws
    act(() => { saveDraft(OWNER, 't1', { text: 'On', mode: 'reply', outcome: '' }) })
    act(() => { saveDraft(OWNER, 't1', { text: 'One', mode: 'reply', outcome: 'fixed' }) })
    expect(draws).toBe(after)
    expect(readDraft(OWNER, 't1')).toEqual({ text: 'One', mode: 'reply', outcome: 'fixed' })   // CONTROL: it was kept
  })

  it('follows a draft kept in another tab', () => {
    const { result } = renderHook(() => useDraftIds(OWNER))
    localStorage.setItem(DRAFTS_KEY, JSON.stringify({ owner: OWNER, drafts: { t7: { text: 'From the other tab', mode: 'reply', outcome: '', at: 1 } } }))
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: DRAFTS_KEY })) })
    expect([...result.current]).toEqual(['t7'])
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'something.else' })) })
    expect([...result.current]).toEqual(['t7'])
  })

  it('with nobody signed in there are none', () => {
    saveDraft(OWNER, 't1', { text: 'One', mode: 'reply', outcome: '' })
    const { result } = renderHook(() => useDraftIds(null))
    expect([...result.current]).toEqual([])
  })
})
