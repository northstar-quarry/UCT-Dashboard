// ⭐ (review of #3762, L9) Chart Settings' Modify door with the inspector's plain words: the window closes only when the
// words were placed in the studio; otherwise it stays open and the member is told why.
import { describe, it, expect, vi } from 'vitest'
import { modifyDefinition, plainWordsNotSent, NOT_OPENED } from './modifyDoor'

const api = (answer) => ({ openCreateIndicatorFor: vi.fn(() => answer), openCreateIndicator: vi.fn(() => true) })

describe('the Modify door', () => {
  it('words placed: the studio opens on the definition and SENDS them; Chart Settings closes', () => {
    const a = api({ ok: true, prefilled: true, draft: false, editing: true })
    const close = vi.fn()
    const res = modifyDefinition(a, 'u_1', { seed: '  dashed, 150 days ' }, close)
    expect(a.openCreateIndicatorFor).toHaveBeenCalledWith({ defId: 'u_1', seed: 'dashed, 150 days', send: true })
    expect(res.prefilled).toBe(true)
    expect(close).toHaveBeenCalledTimes(1)
    expect(plainWordsNotSent(res)).toBeNull()
  })
  it.each([
    ['a kept conversation restored instead', { ok: true, prefilled: false, draft: true, editing: true }, /kept conversation/],
    ['the same conversation already open', { ok: true, prefilled: false, draft: false, editing: true }, /already open/],
    ['no access', { ok: false, reason: 'access', prefilled: false }, /not open on this account/],
    ['a read-only chart', { ok: false, reason: 'readonly', prefilled: false }, /cannot be changed from this chart/],
    ['an unknown definition', { ok: false, reason: 'unknown-definition', prefilled: false }, /no longer on this chart/],
  ])('words NOT placed (%s): Chart Settings stays open and the reason is said', (_, answer, words) => {
    const close = vi.fn()
    const res = modifyDefinition(api(answer), 'u_1', { seed: 'dashed' }, close)
    expect(close).not.toHaveBeenCalled()
    expect(plainWordsNotSent(res)).toMatch(words)
    expect(plainWordsNotSent(res)).toMatch(/not sent/)
  })
  it('a door that throws or answers nothing is "not opened", said, and the window stays', () => {
    const close = vi.fn()
    const throws = { openCreateIndicatorFor: () => { throw new Error('x') } }
    expect(modifyDefinition(throws, 'u_1', { seed: 'dashed' }, close)).toBe(NOT_OPENED)
    expect(modifyDefinition({}, 'u_1', { seed: 'dashed' }, close)).toBe(NOT_OPENED)
    expect(modifyDefinition(null, 'u_1', { seed: 'dashed' }, close)).toBe(NOT_OPENED)
    expect(close).not.toHaveBeenCalled()
    expect(plainWordsNotSent(NOT_OPENED)).toMatch(/could not be opened here/)
  })
  it('CONTROL: with no words it opens the studio and closes Chart Settings, as it always did', () => {
    const a = api(null)
    const close = vi.fn()
    expect(modifyDefinition(a, 'u_1', null, close)).toBe(true)
    expect(a.openCreateIndicator).toHaveBeenCalledWith({ defId: 'u_1' })
    expect(a.openCreateIndicatorFor).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })
})
