// The report panel's drafts (Release 2 spec B3): per kind, in memory only, one token per draft.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDraft, draftToken, getDraft, newToken, resetDrafts, setDraft } from './reportDraft'

beforeEach(() => { resetDrafts() })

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

  it('the token of a draft does not change while the member types, or between sends', () => {
    setDraft('problem', 'a')
    const first = draftToken('problem')
    setDraft('problem', 'ab')
    setDraft('problem', 'abc')
    expect(draftToken('problem')).toBe(first)
    expect(draftToken('problem')).toBe(first)
    expect(getDraft('problem').token).toBe(first)
    // each kind has its own
    expect(draftToken('idea')).not.toBe(first)
  })

  it('clearing a draft (a successful send) drops the words AND the token: the next report is a new one', () => {
    setDraft('problem', 'first report')
    const first = draftToken('problem')
    clearDraft('problem')
    expect(getDraft('problem')).toBeNull()
    expect(draftToken('problem')).not.toBe(first)
  })

  it('clearing one kind leaves the others', () => {
    setDraft('problem', 'p')
    setDraft('idea', 'i')
    clearDraft('problem')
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

  it('writes nothing to storage', () => {
    const local = vi.spyOn(Storage.prototype, 'setItem')
    setDraft('problem', 'a position of 400 shares')
    draftToken('problem')
    clearDraft('problem')
    resetDrafts()
    expect(local).not.toHaveBeenCalled()
    local.mockRestore()
  })
})
