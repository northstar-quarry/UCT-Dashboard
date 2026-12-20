// A deleted member's kept Floor post renders as "Former member", muted, with no avatar request
// (owner ruling 2026-12-19, iOS app program PR-7a). The server half is tests/test_community_erasure.py.
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { Author, Avatar, FORMER_MEMBER_ID } from './util.jsx'

describe('Former member author', () => {
  it('names a deleted member "Former member", muted, never their old name', () => {
    const { container } = render(<Author info={{ name: 'Former member', is_mentor: false, former: true }} />)
    const name = container.querySelector('.name')
    expect(name.textContent).toBe('Former member')
    expect(name.classList.contains('former')).toBe(true)
    expect(container.querySelector('.mentor-tag')).toBeNull()
  })

  it('a live member keeps their name and no muted class', () => {
    const { container } = render(<Author info={{ name: 'Alex', is_mentor: false }} />)
    const name = container.querySelector('.name')
    expect(name.textContent).toBe('Alex')
    expect(name.classList.contains('former')).toBe(false)
  })

  it('the avatar of a former member requests no image and shows no initials', () => {
    const { container } = render(<Avatar id={FORMER_MEMBER_ID} info={{ name: 'Former member', former: true }} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.avatar').dataset.former).toBe('true')
    expect(container.textContent).not.toMatch(/FM/)
  })

  it('a live member avatar still requests their image', () => {
    const { container } = render(<Avatar id="u-1" info={{ name: 'Alex' }} />)
    expect(container.querySelector('img').getAttribute('src')).toBe('/api/auth/avatar/u-1')
  })
})
