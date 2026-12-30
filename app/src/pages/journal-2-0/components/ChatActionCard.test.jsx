import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ChatActionCard from './ChatActionCard'

const card = (preview, more) => render(<ChatActionCard pendingAction={{ name: 'mute_setup', args: {}, preview }} onConfirm={() => {}} onCancel={() => {}} {...more} />)

describe('ChatActionCard', () => {
  it('asks in the words of the server, with what to think of, and answers', () => {
    const onConfirm = vi.fn(), onCancel = vi.fn()
    card({ narration: 'Change your max risk per trade from 1% to 2%.', confirm_label: 'Yes, raise it', elevated: true, contextual_warnings: ['This loosens a limit you set for yourself.'] }, { onConfirm, onCancel })
    const it = screen.getByRole('region', { name: 'Pending Compass action' })
    expect(it).toHaveTextContent('Change your max risk per trade from 1% to 2%.')
    expect(screen.getByRole('listitem')).toHaveTextContent('This loosens a limit you set for yourself.')
    fireEvent.click(screen.getByRole('button', { name: 'Yes, raise it' }))
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect([onConfirm.mock.calls.length, onCancel.mock.calls.length]).toEqual([1, 1])
  })

  it('a text it would keep can be read in full before the answer, with the keyboard too', () => {
    card({ narration: 'Save this as your profile, what Compass knows about you.', confirm_label: 'Save it', profile: '## Style\n- Swings, **two to ten** days' })
    const text = screen.getByRole('region', { name: 'What it would keep about you' })
    expect(text).toHaveAttribute('tabindex', '0')
    expect(text.querySelector('li')).toHaveTextContent('Swings, two to ten days')
    expect(text.textContent).not.toMatch(/[#*]/)
  })

  it('has no box for a text where there is none, and draws nothing without a question', () => {
    const { unmount } = card({ narration: 'Mute VCP until January 15.' })
    expect(screen.getAllByRole('region')).toHaveLength(1)
    unmount()
    const { container } = render(<ChatActionCard pendingAction={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
