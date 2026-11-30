// ⭐ H13 — comments on a bar of a shared indicator: the panel, with the server's door faked.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import BarComments from './BarComments'
import { proposalText, byWords } from './barCommentsDoor'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const BARS = [{ t: '2026-11-19' }, { t: '2026-11-20' }]

function fakeDoor({ canPropose }) {
  const held = [{ id: 1, barTime: '2026-11-20', body: 'It fired here and should not have.', by: canPropose ? 'member' : 'author', canDelete: canPropose }]
  return {
    list: vi.fn(async (defId, barTime) => ({
      role: canPropose ? 'author' : 'member', canPropose, bars: ['2026-11-20'],
      comments: held.filter((c) => c.barTime === barTime),
    })),
    add: vi.fn(async (defId, barTime, body) => { held.push({ id: held.length + 1, barTime, body, by: 'you', canDelete: true }); return {} }),
    remove: vi.fn(async () => ({ deleted: true })),
  }
}

async function open(props) {
  render(<BarComments defId="u_000000000001" bars={BARS} tf="D" {...props} />)
  await act(async () => { fireEvent.click(screen.getByTestId('bar-comments-toggle')) })
  await act(async () => {})
}

describe('comments on a bar', () => {
  it('reads nothing until opened; then the latest bar\'s comments, with who wrote each in words', async () => {
    const door = fakeDoor({ canPropose: false })
    render(<BarComments defId="u_000000000001" bars={BARS} door={door} />)
    expect(door.list).not.toHaveBeenCalled()
    cleanup()
    await open({ door })
    expect(door.list).toHaveBeenCalledWith('u_000000000001', '2026-11-20')
    const item = screen.getByTestId('bar-comment')
    expect(item.textContent).toContain('The author')
    expect(item.textContent).toContain('It fired here and should not have.')
    expect(screen.getByTestId('bar-comments-count').textContent).toBe('1 bar of this indicator has comments.')
  })

  it('a member is not offered a fix; the author is, and it goes to the assistant\'s box as a proposal to send', async () => {
    const onPropose = vi.fn()
    await open({ door: fakeDoor({ canPropose: false }), onPropose })
    expect(screen.queryByTestId('bar-comment-propose')).toBeNull()
    cleanup()
    await open({ door: fakeDoor({ canPropose: true }), onPropose })
    fireEvent.click(screen.getByTestId('bar-comment-propose'))
    expect(onPropose).toHaveBeenCalledTimes(1)
    const text = onPropose.mock.calls[0][0]
    expect(text).toMatch(/^A comment on the bar of .*2026 says: “It fired here and should not have\.”\. Propose a change/)
    expect(text).not.toMatch(/—/)
  })

  it('adding a comment sends it for the pinned bar and reads the thread again', async () => {
    const door = fakeDoor({ canPropose: false })
    await open({ door })
    await act(async () => { fireEvent.click(screen.getByTestId('bar-comments-prev')) })
    await act(async () => {})
    expect(screen.getByTestId('bar-comments-none')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('bar-comment-input'), { target: { value: '  late signal  ' } })
    await act(async () => { fireEvent.click(screen.getByTestId('bar-comment-send')) })
    await act(async () => {})
    expect(door.add).toHaveBeenCalledWith('u_000000000001', '2026-11-19', 'late signal')
    expect(within(screen.getByTestId('bar-comments-list')).getByText('late signal')).toBeInTheDocument()
  })

  it('a refusal from the server is said', async () => {
    const door = { ...fakeDoor({ canPropose: false }), list: vi.fn(async () => { throw new Error('You have no indicator with that id.') }) }
    await open({ door })
    expect(screen.getByTestId('bar-comments-error').textContent).toBe('You have no indicator with that id.')
  })

  it('CONTROL: no indicator or no bars, no panel; words never name a member', () => {
    const { container } = render(<BarComments defId={null} bars={BARS} />)
    expect(container.firstChild).toBeNull()
    expect([byWords('you'), byWords('author'), byWords('member'), byWords('u-123')]).toEqual(
      ['You', 'The author', 'A member', 'A member'])
    expect(proposalText('20 Nov 2026', 'a\n  b')).toContain('“a b”')
  })
})
