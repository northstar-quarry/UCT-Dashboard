// (2026-12-30, `uct.press.keptClip`, on for everyone) A CHART SLOT'S FLIP AS THE CHANGED VALUE OF A CLIP BOTH LAYERS
// ALWAYS CARRY. A `clip-path` that comes and goes makes Blink build the paint properties of both charts anew in the frame
// that shows the press (lab, 3x CPU: 15.5 to 12.6 ms of main thread a flip). The picture is the same either way.
//   K1 off: the classes are today's, to the letter
//   K2 on: one class still makes the difference, and the swap in the DOM leaves what React would render
//   K3 on: a kept board, and a layer with no shown class, are as they were
//   K4 the style: wide open on the layer shown, nothing left of the hidden one, and nothing but clips
//   K5 every chart slot that carries it is absolutely positioned: `clip` cuts nothing else, and both charts would show
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { boardLayerProps, swapLayerDom, SLOT_HIDDEN_CLASS } from './boardLayer'
import { __setPressKeptClipForTests } from './pressSwitch'
import styles from './boardLayer.module.css'

const SLOT = { keepLayout: true }
const tokens = (hidden, cls = 'front', o = SLOT) => boardLayerProps(hidden, cls, o).className.split(' ')
afterEach(() => { cleanup(); __setPressKeptClipForTests(null) })

describe('the kept clip', () => {
  it('K1 on with nothing set; off, the two class lists are exactly what they were', () => {
    expect(tokens(false), 'it is not on by default').toContain(styles.slotLayerClip)
    __setPressKeptClipForTests(false)
    expect(boardLayerProps(false, 'front', SLOT)).toEqual({ className: 'front', inert: false, 'aria-hidden': undefined })
    expect(boardLayerProps(true, 'front', SLOT)).toEqual({ className: `front ${SLOT_HIDDEN_CLASS}`, inert: false, 'aria-hidden': true })
  })

  it('K2 on, both layers carry the clip, the hidden class alone makes the difference, and a swap leaves what React renders', () => {
    __setPressKeptClipForTests(true)
    expect(tokens(false)).toEqual(['front', styles.slotLayerClip])
    expect(tokens(true)).toEqual(['front', styles.slotLayerClip, SLOT_HIDDEN_CLASS])
    const Two = ({ front }) => [0, 1].map((i) => <div key={i} data-l={i} {...boardLayerProps(i !== front, 'front', SLOT)} data-db-layer={i === front ? 'front' : 'shadow'} />)
    const r = render(<Two front={0} />), html = () => [0, 1].map((i) => r.container.querySelector(`[data-l="${i}"]`).outerHTML)
    const els = [0, 1].map((i) => r.container.querySelector(`[data-l="${i}"]`))
    swapLayerDom(els[0], els[1])
    const swapped = html()
    r.rerender(<Two front={1} />)
    expect(html()).toEqual(swapped)
    expect(els[1].classList.contains(styles.slotLayerClip) && !els[1].classList.contains(SLOT_HIDDEN_CLASS)).toBe(true)
  })

  it('K3 on, a kept board and a layer with no shown class are as they were', () => {
    const all = () => [boardLayerProps(true, 'front'), boardLayerProps(false, 'front'), boardLayerProps(true, undefined, SLOT), boardLayerProps(false, undefined, SLOT)]
    __setPressKeptClipForTests(false)
    const was = all()
    __setPressKeptClipForTests(true)
    expect(all()).toEqual(was)
  })

  it('K4 the style is clips alone: open on the layer shown, shut on the hidden one', () => {
    const css = fs.readFileSync(path.resolve(__dirname, 'boardLayer.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = (sel) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].trim() === sel).map((m) => m[2].split(';').map((d) => d.trim()).filter(Boolean))
    expect(rule('.slotLayerClip')).toEqual([['clip: rect(-9999px, 9999px, 9999px, -9999px)']])
    expect(rule('.slotLayerClip.slotLayerHidden')).toEqual([['clip-path: none', 'clip: rect(0, 0, 0, 0)']])
    expect(css.match(/slotLayerClip/g), 'another rule names it').toHaveLength(2)
  })

  it('K5 every caller that keeps its layout is the one absolutely positioned layer box', () => {
    const src = path.resolve(__dirname, '../..')
    const files = fs.readdirSync(src, { recursive: true }).map(String).filter((f) => /\.jsx?$/.test(f) && !/\.test\.jsx?$|boardLayer\.js$/.test(f))
    expect(files.length, 'the control: the walk read the app').toBeGreaterThan(1000)
    const calls = files.flatMap((f) => fs.readFileSync(path.join(src, f), 'utf8').match(/boardLayerProps\([^\n]*keepLayout: true[^\n]*?\}\)/g) || [])
    expect(calls.length, 'the control: the chart slots').toBeGreaterThanOrEqual(2)
    for (const c of calls) expect(c).toMatch(/^boardLayerProps\([^,]+, dbStyles\.layer, \{ keepLayout: true \}\)$/)
    const css = fs.readFileSync(path.resolve(__dirname, 'doubleBuffer.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const layer = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /\.layer(?![\w-])/.test(m[1]))
    expect(layer).toHaveLength(1)
    expect(layer[0][2]).toMatch(/position:\s*absolute/)
  })
})
