// QA pass 4 (2026-12-21): the New Post sheet told a phone member to "paste an image with Ctrl+V".
import { describe, it, expect } from 'vitest'
import { detailsPlaceholder } from './composerHint'

describe('the New Post details hint names a key only where there is a keyboard', () => {
  it('on a touch screen it names the Image button, and no key', () => {
    const t = detailsPlaceholder(true)
    expect(t).toMatch(/Image button/)
    expect(t).not.toMatch(/Ctrl|Cmd|⌘/)
  })
  it('with a keyboard it still names the paste key', () => {
    expect(detailsPlaceholder(false)).toMatch(/Ctrl\+V/)
  })
  it('both say how to tag a symbol', () => {
    for (const touch of [true, false]) expect(detailsPlaceholder(touch)).toMatch(/\$TICKER/)
  })
})
