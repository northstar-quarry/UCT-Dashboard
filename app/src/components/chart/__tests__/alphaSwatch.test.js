// A see-through colour's swatch shows its hue: solid on the left, as it is over a checkerboard on the right.
// ⚰️ A 10 % cyan fill colour read as a black square on the dark settings panel (P17x capability-M030).
import { describe, it, expect } from 'vitest'
import { swatchBackground } from '../ColorPicker'

describe('the colour swatch', () => {
  it('an opaque colour is its plain background', () => {
    expect(swatchBackground('#26a69a')).toEqual({ background: '#26a69a' })
    expect(swatchBackground('#26A69AFF').background).not.toMatch(/gradient/)
  })
  it('a see-through one shows the hue solid beside the colour as it is', () => {
    const bg = swatchBackground('#00BCD41A').background
    expect(bg).toMatch(/^linear-gradient\(90deg, #00BCD4 0 50%, /i)
    expect(bg).toMatch(/1A 50% 100%\)/i)
    expect(bg).toMatch(/repeating-conic-gradient/)
    expect(swatchBackground('rgba(0, 188, 212, 0.1)').background).toMatch(/linear-gradient/)
  })
})
