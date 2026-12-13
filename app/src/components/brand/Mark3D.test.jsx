// brand/Mark3D: the live 3D compass (direction A, machined satin; owner's pick 2026-12-13).
//   M1 a solid edge: both ends are lit faces, the slices between are side walls, spaced ≤ ~0.6 px at sidebar size
//   M2 its box is exactly size x size from the first render (the nav never shifts while it mounts)
//   M3 'turn' animates one eased turn then a rest; 'spin' turns continuously; 'still' never animates
//   M4 reduced motion: never animates, not even on hover
//   M5 hover plays one turn for a mouse only, never on top of a turn already playing
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import Mark3D from './Mark3D'
import { mark3dSlices, MARK3D_FRAME } from './mark3dGeometry'

function stubMotion(reduce = false) {
  vi.stubGlobal('matchMedia', vi.fn((q) => ({ matches: reduce && q.includes('reduce'), addEventListener() {}, removeEventListener() {} })))
  const animate = vi.fn(() => ({ cancel: vi.fn(), currentTime: 0, playState: 'running' }))
  Element.prototype.animate = animate
  return animate
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete Element.prototype.animate
})

describe('Mark3D', () => {
  it('M1 slices: lit faces at both ends, side walls between, a tight edge', () => {
    const s = mark3dSlices(46)
    expect(s[0].face).toBe(true)
    expect(s.at(-1).face).toBe(true)
    expect(s.slice(1, -1).every((x) => !x.face)).toBe(true)
    const gap = (s.at(-1).z - s[0].z) / (s.length - 1)
    expect(gap).toBeLessThanOrEqual(0.7)
    expect(s.at(-1).z).toBeCloseTo(46 * 0.075 / 2)
    expect(mark3dSlices(2000).length).toBeLessThanOrEqual(28)    // a hero-sized mark never explodes the layer count
    expect(MARK3D_FRAME).toEqual({ cx: 0.5, cy: 0.5, side: 1 })
  })

  it('M2 the box is size x size from the first render', () => {
    stubMotion()
    const { container } = render(<Mark3D size={46} data-brand-logo="" />)
    const root = container.firstChild
    expect(root.style.width).toBe('46px')
    expect(root.style.height).toBe('46px')
    expect(root.hasAttribute('data-brand-logo')).toBe(true)
    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelectorAll('[data-mark3d-spin] > svg').length).toBe(mark3dSlices(46).length)
  })

  it('M3 motion modes', () => {
    let animate = stubMotion()
    render(<Mark3D motion="still" />)
    expect(animate).not.toHaveBeenCalled()
    cleanup()

    animate = stubMotion()
    render(<Mark3D motion="turn" speed={7} />)
    expect(animate).toHaveBeenCalledTimes(1)
    const [frames, opts] = animate.mock.calls[0]
    expect(frames.at(-2).transform).toBe('rotateY(360deg)')
    expect(frames.at(-2).offset).toBeLessThan(0.5)               // a turn, then a rest
    expect(opts).toMatchObject({ duration: 7000, iterations: Infinity })
    cleanup()

    animate = stubMotion()
    render(<Mark3D motion="spin" speed={9} />)
    expect(animate.mock.calls[0][0]).toHaveLength(2)
    expect(animate.mock.calls[0][1]).toMatchObject({ duration: 9000, iterations: Infinity })
  })

  it('M4 reduced motion: still, even on hover', () => {
    const animate = stubMotion(true)
    const { container } = render(<Mark3D motion="turn" turnOnHover />)
    fireEvent.pointerEnter(container.firstChild, { pointerType: 'mouse' })
    expect(animate).not.toHaveBeenCalled()
  })

  it('M5 hover turns once for a mouse, never for touch, never twice at once', () => {
    const animate = stubMotion()
    const { container } = render(<Mark3D motion="still" turnOnHover />)
    fireEvent.pointerEnter(container.firstChild, { pointerType: 'touch' })
    expect(animate).not.toHaveBeenCalled()
    fireEvent.pointerEnter(container.firstChild, { pointerType: 'mouse' })
    expect(animate).toHaveBeenCalledTimes(1)
    fireEvent.pointerEnter(container.firstChild, { pointerType: 'mouse' })   // still running
    expect(animate).toHaveBeenCalledTimes(1)
  })
})
