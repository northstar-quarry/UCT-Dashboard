// A slider keeps its place and its width while it is dragged. What stands beside it in the row has one width whatever it says: a
// text or a button that grows moves the slider under the pointer, which changes the value, which moves it back.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = (file) => readFileSync(resolve(globalThis.process.cwd(), 'src', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The last value a class gets for a property, in the order of the file: inside `media`, or outside every @media block. */
function valueOf(text, name, prop, media = null) {
  const blocks = [...text.matchAll(/@media\s*([^{]+)\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)]
  const part = media ? blocks.filter((m) => m[1].includes(media)).map((m) => m[2]).join('\n') : blocks.reduce((t, m) => t.replace(m[0], ''), text)
  return [...part.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].split(',').some((s) => s.trim() === `.${name}`))
    .flatMap((m) => [...m[2].matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].filter((d) => d[1] === prop).map((d) => d[2].trim())).at(-1) ?? null
}

describe('a slider stands still while it is dragged', () => {
  it('in a replay: Play, Pause and Restart are one width, on a touch screen too', () => {
    const text = css('pages/journal-2-0/components/notebook/BarReplay.module.css'), wide = valueOf(text, 'playBtn', 'min-width')
    expect(parseFloat(wide)).toBeGreaterThanOrEqual(92)
    expect(valueOf(text, 'playBtn', 'min-width', 'max-width: 1024px') ?? wide).toBe(wide)
  })
  it('in the joystick’s sheet: the name of what the thumb is on has one width', () => {
    expect(valueOf(css('hub/hub.module.css'), 'scrubRangeValue', 'flex')).toMatch(/^0 0 \d+(%|px)$/)
  })
  it('in the read-aloud bar and a color’s opacity: the number has room for its longest', () => {
    expect(parseFloat(valueOf(css('components/voice/AudioPlayerBar.module.css'), 'time', 'min-width'))).toBeGreaterThanOrEqual(34)
    expect(parseFloat(valueOf(css('components/chart/ColorPicker.module.css'), 'opacityValue', 'min-width'))).toBeGreaterThanOrEqual(30)
  })
  it('the check reads the last rule, and the screen it is for', () => {
    const text = '.a { min-width: 92px; } @media (max-width: 1024px) { .a, .b { min-width: 44px; } } .a { color: red; }'
    expect(valueOf(text, 'a', 'min-width')).toBe('92px')
    expect(valueOf(text, 'a', 'min-width', 'max-width: 1024px')).toBe('44px')
    expect(valueOf(text, 'c', 'min-width')).toBe(null)
  })
})
