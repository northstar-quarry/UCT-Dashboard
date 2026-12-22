// App defect D9: the alert-tone hint says "Tap" for a finger (the app, a touch screen) and "Click" for a mouse.
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import SoundPicker from './SoundPicker'

const realMM = window.matchMedia
const pointer = (coarse) => {
  window.matchMedia = (q) => ({ matches: coarse && /pointer:\s*coarse/.test(q), media: q,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
}
afterEach(() => { window.matchMedia = realMM; delete window.uctNative })
const draw = () => render(<SoundPicker enabled value="chime" onPick={() => {}} onToggle={() => {}} />)

describe('SoundPicker wording', () => {
  it('a mouse: "Click a tone"', () => {
    pointer(false)
    draw()
    expect(screen.getByText(/Click a tone below/)).toBeTruthy()
  })
  it('a touch screen: "Tap a tone"', () => {
    pointer(true)
    draw()
    expect(screen.getByText(/Tap a tone below/)).toBeTruthy()
  })
  it('inside the phone app: "Tap a tone", whatever the pointer reports', () => {
    pointer(false)
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [] }
    draw()
    expect(screen.getByText(/Tap a tone below/)).toBeTruthy()
  })
})
