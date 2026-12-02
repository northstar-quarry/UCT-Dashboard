// ⭐⭐ (2026-12-02) The inspector's "Change it in plain words" bar (gap 3 of the 36ca97db57 audit): where the Modify door
// is open for this indicator, the words go through it (`definitionDoors.modify(defId, {seed})`), and the studio opens on
// the indicator (its formula, or its saved script as the working script) and sends them. Elsewhere it stays "Soon".
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { PlainWordsBar } from './ChartSettingsIndicators'
import WINDOW_SRC from './ChartSettingsIndicators.jsx?raw'
import PANE_SRC from './pane/ChartPane.jsx?raw'

afterEach(cleanup)

const Glyph = () => null
const bar = (onSend) => render(<PlainWordsBar name="Bar By Bar Sum" onSend={onSend} styles={{}} modalStyles={{}} soonDescId="soon" Icon={Glyph} />)

describe('the plain-words bar', () => {
  it('with the door open: typed words are sent through it (button and Enter), trimmed; empty words send nothing', () => {
    const onSend = vi.fn()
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
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend.mock.calls).toEqual([['dashed, 150 days'], ['dashed, 150 days']])
    expect(screen.queryByText('Soon')).toBeNull()
  })
  it('CONTROL: with no door it is the disabled "Soon" placeholder it was', () => {
    bar(null)
    expect(screen.queryByTestId('inspector-plain-words')).toBeNull()
    expect(screen.getByLabelText('Change Bar By Bar Sum in plain words (coming soon)').disabled).toBe(true)
    expect(screen.getByText('Soon')).toBeTruthy()
  })
  it('the inspector hands it the Modify door with the words as the seed, and the pane opens the studio and sends them', () => {
    expect(WINDOW_SRC).toMatch(/onSend=\{canModify \? \(words\) => definitionDoors\.modify\(def\.id, \{ seed: words \}\) : null\}/)
    expect(PANE_SRC).toMatch(/openCreateIndicatorFor\?\.\(\{ defId, seed, send: true \}\)/)
  })
})
