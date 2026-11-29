// (2026-11-29) THE CHART SLOT'S HIDDEN LAYER IS HIDDEN BY NON-INHERITED PROPERTIES ONLY (boardLayer.js boardLayerProps).
// Toggling an INHERITED property (visibility, pointer-events, inert) on a layer restyles its whole subtree when the
// subtree uses custom properties or holds svg, canvas or buttons (every chart): 1,428 elements, ~10 ms of style in
// the frame of every arrow press (cloud rig trace+inv run 46286468224). A clip restyles the two layer elements only.
import { describe, it, expect, vi } from 'vitest'
import { render, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fs from 'node:fs'
import path from 'node:path'
import { boardLayerProps, useLayerFocusFixup, HIDDEN_LAYER_SELECTOR, BOARD_LAYER_CLASS, SLOT_HIDDEN_CLASS } from './boardLayer'

// properties a hidden-layer class may set: NOT inherited, so a toggle never walks the subtree
const NON_INHERITED_OK = new Set(['clip-path', 'opacity', 'z-index', 'transform', 'contain', 'isolation'])

describe('the chart slot hides with a clip', () => {
  it('C1 (red first) a keepLayout hidden layer carries the clip class, never the visibility class', () => {
    const h = boardLayerProps(true, 'front', { keepLayout: true })
    expect(h.className.split(' ')).toContain(SLOT_HIDDEN_CLASS)
    expect(h.className.split(' ')).not.toContain(BOARD_LAYER_CLASS)
    expect(h.className.split(' ')).toContain('front')
    expect(h.inert).toBe(false)
    expect(h['aria-hidden']).toBe(true)
    // a kept board keeps its visibility layer
    expect(boardLayerProps(true, 'pinned').className).toBe(BOARD_LAYER_CLASS)
  })

  it('C2 (red first) .slotLayerHidden declares only non-inherited properties', () => {
    const css = fs.readFileSync(path.resolve(__dirname, 'boardLayer.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const m = css.match(/\.slotLayerHidden\s*\{([^}]*)\}/)
    expect(m, 'no .slotLayerHidden rule').toBeTruthy()
    const props = m[1].split(';').map((d) => d.split(':')[0].trim()).filter(Boolean)
    expect(props.length).toBeGreaterThan(0)
    expect(props.filter((p) => !NON_INHERITED_OK.has(p)), 'an inherited (or unvetted) property on the slot hide').toEqual([])
    expect(props).toContain('clip-path')
  })

  it('C3 HIDDEN_LAYER_SELECTOR matches inside the slot clip class', () => {
    const { container } = render(<div><div className={SLOT_HIDDEN_CLASS}><button data-x="in" /></div><button data-x="out" /></div>)
    expect(container.querySelector('[data-x="in"]').closest(HIDDEN_LAYER_SELECTOR)).not.toBeNull()
    expect(container.querySelector('[data-x="out"]').closest(HIDDEN_LAYER_SELECTOR)).toBeNull()
  })
})

describe('a Tab into a clipped layer is sent to the front', () => {
  function Slot({ front, focusFront }) {
    const els = []
    useLayerFocusFixup(front, () => els, focusFront)
    return <div>{[0, 1].map((i) => <div key={i} ref={(el) => { els[i] = el }}><button data-b={i}>b{i}</button></div>)}</div>
  }
  it('C4 (red first) focus landing in the hidden layer moves to the front; focus in the front is left alone', () => {
    let host
    const focusFront = vi.fn(() => host.querySelector('[data-b="0"]').focus())
    const r = render(<Slot front={0} focusFront={focusFront} />)
    host = r.container
    host.querySelector('[data-b="1"]').focus()
    expect(focusFront).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(host.querySelector('[data-b="0"]'))
    focusFront.mockClear()
    host.querySelector('[data-b="0"]').focus()
    expect(focusFront).not.toHaveBeenCalled()
  })

  // the three ways focus reaches a clipped layer's control: Tab forward, Shift+Tab back, a script's focus()
  function Row({ front, focusFront }) {
    const els = []
    useLayerFocusFixup(front, () => els, focusFront)
    return (<div>
      <button data-x="before">before</button>
      {[0, 1].map((i) => <div key={i} ref={(el) => { els[i] = el }}><button data-b={i}>b{i}</button></div>)}
      <button data-x="after">after</button>
    </div>)
  }
  for (const [name, go] of [
    ['C5 (red first) Tab forward', async (u, host) => { host.querySelector('[data-b="0"]').focus(); await u.tab() }],
    ['C6 (red first) Shift+Tab back', async (u, host) => { host.querySelector('[data-x="after"]').focus(); await u.tab({ shift: true }) }],
    ['C7 (red first) a script focus()', async (u, host) => { act(() => { host.querySelector('[data-b="1"]').focus() }) }],
  ]) {
    it(`${name} into the hidden layer ends on the front, never inside the hidden layer`, async () => {
      const u = userEvent.setup()
      let host
      const focusFront = vi.fn(() => host.querySelector('[data-b="0"]').focus())
      const r = render(<Row front={0} focusFront={focusFront} />)
      host = r.container
      await go(u, host)
      expect(focusFront, 'focus reached the hidden layer without the redirect firing').toHaveBeenCalled()
      expect(host.querySelector('[data-b="1"]').contains(document.activeElement), 'focus stayed in the hidden layer').toBe(false)
    })
  }
})
