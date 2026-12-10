// Settings > Notifications showpiece (owner's pick B, 2026-12-06): every alert tone is a chip you click to hear and pick,
// instead of a dropdown plus a Preview button.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const played = []
vi.mock('../../utils/alertSound', () => ({
  ALERT_SOUNDS: [{ key: 'chime', label: 'Chime' }, { key: 'bell', label: 'Bell' }, { key: 'radar', label: 'Radar' }],
  previewSound: (k) => played.push(k),
}))
import SoundPicker from './SoundPicker'

beforeEach(() => { played.length = 0 })

describe('<SoundPicker>', () => {
  it('shows every tone, marks the chosen one', () => {
    render(<SoundPicker enabled value="bell" onPick={() => {}} onToggle={() => {}} />)
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Chime', 'Bell', 'Radar'])
    expect(screen.getByRole('radio', { name: 'Bell' }).getAttribute('aria-checked')).toBe('true')
  })
  it('clicking a tone plays it and picks it', () => {
    const onPick = vi.fn()
    render(<SoundPicker enabled value="chime" onPick={onPick} onToggle={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Radar' }))
    expect(played).toEqual(['radar'])
    expect(onPick).toHaveBeenCalledWith('radar')
  })
  it('clicking the tone already chosen just plays it again', () => {
    const onPick = vi.fn()
    render(<SoundPicker enabled value="chime" onPick={onPick} onToggle={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Chime' }))
    expect(played).toEqual(['chime'])
    expect(onPick).not.toHaveBeenCalled()
  })
  it('the switch turns sound on and off; off still lets you hear the tones but greys them', () => {
    const onToggle = vi.fn()
    const { rerender } = render(<SoundPicker enabled value="chime" onPick={() => {}} onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Alert sound' }))
    expect(onToggle).toHaveBeenCalledWith(false)
    rerender(<SoundPicker enabled={false} value="chime" onPick={() => {}} onToggle={onToggle} />)
    expect(screen.getByRole('radiogroup').getAttribute('data-off')).toBe('true')
  })
})
