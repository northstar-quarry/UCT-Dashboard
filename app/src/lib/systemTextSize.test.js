import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./nativeBridge', () => ({
  hasNativeCapability: vi.fn(() => true),
  getSystemTextSize: vi.fn(async () => ({ scale: 1, category: 'l' })),
  onSystemTextSizeChange: vi.fn(() => () => {}),
}))

import * as bridge from './nativeBridge'
import {
  TEXT_SCALE_ATTR, TEXT_SCALE_KEY, TEXT_SCALE_MAX, TEXT_SCALE_MIN, TEXT_SCALE_VAR, applyTextScale, clampTextScale,
  installSystemTextSize,
} from './systemTextSize'

const settle = () => new Promise((r) => setTimeout(r, 0))
const root = () => document.documentElement

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  bridge.hasNativeCapability.mockReturnValue(true)
  applyTextScale(1)
})

describe('the scale the page applies', () => {
  it('is clamped to what the layouts hold; junk is the default', () => {
    expect(TEXT_SCALE_MIN).toBe(0.9)
    expect(TEXT_SCALE_MAX).toBe(1.25)
    expect(clampTextScale(1.12)).toBe(1.12)
    expect(clampTextScale(3.12)).toBe(1.25) // the largest accessibility size
    expect(clampTextScale(0.82)).toBe(0.9)
    for (const bad of [NaN, 0, -1, 'big', undefined, null]) expect(clampTextScale(bad)).toBe(1)
  })

  it('sets the attribute and the variable, and 1 removes both', () => {
    expect(applyTextScale(1.3)).toBe(1.25)
    expect(root().getAttribute(TEXT_SCALE_ATTR)).toBe('1.25')
    expect(root().style.getPropertyValue(TEXT_SCALE_VAR)).toBe('1.25')
    expect(applyTextScale(1)).toBe(1)
    expect(root().hasAttribute(TEXT_SCALE_ATTR)).toBe(false)
    expect(root().style.getPropertyValue(TEXT_SCALE_VAR)).toBe('')
  })
})

describe('following the phone', () => {
  it('reads the phone at boot, remembers it, and follows a change', async () => {
    bridge.getSystemTextSize.mockResolvedValue({ scale: 1.12, category: 'xl' })
    let onChange = null
    bridge.onSystemTextSizeChange.mockImplementation((cb) => { onChange = cb; return () => {} })
    installSystemTextSize()
    await settle()
    expect(root().getAttribute(TEXT_SCALE_ATTR)).toBe('1.12')
    expect(localStorage.getItem(TEXT_SCALE_KEY)).toBe('1.12')
    onChange({ scale: 1, category: 'l' })
    expect(root().hasAttribute(TEXT_SCALE_ATTR)).toBe(false)
    expect(localStorage.getItem(TEXT_SCALE_KEY)).toBe('1')
  })

  it('paints with the last known scale before the shell answers (no jump on launch)', () => {
    localStorage.setItem(TEXT_SCALE_KEY, '1.2')
    bridge.getSystemTextSize.mockReturnValue(new Promise(() => {})) // never answers
    installSystemTextSize()
    expect(root().getAttribute(TEXT_SCALE_ATTR)).toBe('1.2')
  })

  it('a browser, the desktop app and an older phone app: nothing at all', async () => {
    bridge.hasNativeCapability.mockReturnValue(false)
    localStorage.setItem(TEXT_SCALE_KEY, '1.2')
    const off = installSystemTextSize()
    await settle()
    expect(typeof off).toBe('function')
    expect(root().hasAttribute(TEXT_SCALE_ATTR)).toBe(false)
    expect(bridge.getSystemTextSize).not.toHaveBeenCalled()
    expect(bridge.onSystemTextSizeChange).not.toHaveBeenCalled()
  })
})
