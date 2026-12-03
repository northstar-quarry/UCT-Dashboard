// ⭐⭐ (2026-12-02) The inspector's "Change it in plain words" bar (gap 3 of the 36ca97db57 audit): where the Modify door
// is open for this indicator, the words go through it (`definitionDoors.modify(defId, {seed})`), and the studio opens on
// the indicator (its formula, or its saved script as the working script) and sends them. Elsewhere it stays "Soon".
// ⭐ (review of #3762, L9) words the door did not place are never dropped: they stay in the bar with the reason, and
// the bar takes no more than the door's own seed cap. Behaviour only: the bar, wired to the real Modify door
// (`pane/modifyDoor.js`) over a stand-in toolbar API.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { PlainWordsBar } from './ChartSettingsIndicators'
import { modifyDefinition } from './pane/modifyDoor'
import { SEED_MAX } from './builder/agentSeams'

afterEach(cleanup)

const Glyph = () => null
const bar = (onSend) => render(<PlainWordsBar name="Bar By Bar Sum" onSend={onSend} styles={{}} modalStyles={{}} soonDescId="soon" Icon={Glyph} />)
/** The bar wired as the inspector wires it: through the pane's Modify door, over a toolbar that answers `answer`. */
function wired(answer) {
  const toolbar = { openCreateIndicatorFor: vi.fn(() => answer) }
  const closeSettings = vi.fn()
  bar((words) => modifyDefinition(toolbar, 'u_00000000r001', { seed: words }, closeSettings))
  return { toolbar, closeSettings }
}
const typeAndSend = (words) => {
  fireEvent.change(screen.getByTestId('inspector-plain-words-input'), { target: { value: words } })
  fireEvent.click(screen.getByTestId('inspector-plain-words-send'))
}

describe('the plain-words bar', () => {
  it('with the door open: typed words are sent through it (button and Enter), trimmed; empty words send nothing', () => {
    const onSend = vi.fn(() => ({ ok: true, prefilled: true }))
    bar(onSend)
    const input = screen.getByTestId('inspector-plain-words-input')
    const send = screen.getByTestId('inspector-plain-words-send')
    expect(input.disabled).toBe(false)
    expect(send.disabled).toBe(true)
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '  dashed, 150 days ' } })
    fireEvent.click(send)
    fireEvent.change(input, { target: { value: 'thicker' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend.mock.calls).toEqual([['dashed, 150 days'], ['thicker']])
    expect(screen.queryByText('Soon')).toBeNull()
  })
  it('CONTROL: with no door it is the disabled "Soon" placeholder it was', () => {
    bar(null)
    expect(screen.queryByTestId('inspector-plain-words')).toBeNull()
    expect(screen.getByLabelText('Change Bar By Bar Sum in plain words (coming soon)').disabled).toBe(true)
    expect(screen.getByText('Soon')).toBeTruthy()
  })
  it('placed: the studio opens on THIS indicator and sends the words; the window closes and the bar empties', () => {
    const { toolbar, closeSettings } = wired({ ok: true, prefilled: true, draft: false, editing: true })
    typeAndSend('dashed, 150 days')
    expect(toolbar.openCreateIndicatorFor).toHaveBeenCalledWith({ defId: 'u_00000000r001', seed: 'dashed, 150 days', send: true })
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('inspector-plain-words-input').value).toBe('')
    expect(screen.queryByTestId('inspector-plain-words-not-sent')).toBeNull()
  })
  it.each([
    ['a kept conversation opened instead', { ok: true, prefilled: false, draft: true, editing: true }],
    ['the door refused', { ok: false, reason: 'access', prefilled: false, draft: false, editing: false }],
  ])('NOT placed (%s): the window stays, the words stay in the bar, and the reason is said', (_, answer) => {
    const { closeSettings } = wired(answer)
    typeAndSend('dashed, 150 days')
    expect(closeSettings).not.toHaveBeenCalled()
    expect(screen.getByTestId('inspector-plain-words-input').value).toBe('dashed, 150 days')
    expect(screen.getByTestId('inspector-plain-words-not-sent').textContent).toMatch(/not sent/)
    // typing again clears the reason
    fireEvent.change(screen.getByTestId('inspector-plain-words-input'), { target: { value: 'dashed' } })
    expect(screen.queryByTestId('inspector-plain-words-not-sent')).toBeNull()
  })
  it('takes no more than the door keeps (`SEED_MAX`), so nothing typed is cut off unseen', () => {
    bar(vi.fn())
    expect(screen.getByTestId('inspector-plain-words-input').maxLength).toBe(SEED_MAX)
  })
})
