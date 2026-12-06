// The sidebar's 3D logo (owner's pick 2026-12-05): a baked still that turns once when pointed at.
import { render, screen, fireEvent, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useMarkTurn, MarkTurn, _resetTurnSprite } from './MarkTurn'

function Probe() {
  const turn = useMarkTurn()
  return (
    <a href="#home" onPointerEnter={turn.start} data-testid="brand" data-turning={String(turn.on)}>
      {turn.on && <MarkTurn onDone={turn.stop} />}
    </a>
  )
}

// jsdom has no AnimationEvent, so React listens for the WebKit name there; a browser sends the plain one.
const ended = (el) => { fireEvent.animationEnd(el); fireEvent(el, new Event('webkitAnimationEnd', { bubbles: true })) }

let loads
class FakeImage {
  set src(v) { loads.push(v); queueMicrotask(() => this.onload?.()) }
}
const reduce = (on) => vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({
  matches: on && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {},
}))

beforeEach(() => { loads = []; _resetTurnSprite(); vi.stubGlobal('Image', FakeImage) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('the sidebar logo turns once when pointed at', () => {
  it('fetches the turn only on the first hover, plays it, and settles back to the still', async () => {
    reduce(false)
    render(<Probe />)
    expect(loads).toHaveLength(0)
    const brand = screen.getByTestId('brand')
    await act(async () => { fireEvent.pointerEnter(brand, { pointerType: 'mouse' }) })
    expect(loads).toHaveLength(1)
    expect(brand).toHaveAttribute('data-turning', 'true')
    const layer = brand.querySelector('[data-mark-turn]')
    expect(layer).not.toBeNull()
    ended(layer)
    expect(brand).toHaveAttribute('data-turning', 'false')
    await act(async () => { fireEvent.pointerEnter(brand, { pointerType: 'mouse' }) })
    expect(loads).toHaveLength(1)   // the sprite is fetched once per page
    expect(brand).toHaveAttribute('data-turning', 'true')
  })

  it('a second hover mid-turn does not restart it', async () => {
    reduce(false)
    render(<Probe />)
    const brand = screen.getByTestId('brand')
    await act(async () => { fireEvent.pointerEnter(brand, { pointerType: 'mouse' }) })
    const layer = brand.querySelector('[data-mark-turn]')
    await act(async () => { fireEvent.pointerEnter(brand, { pointerType: 'mouse' }) })
    expect(brand.querySelector('[data-mark-turn]')).toBe(layer)
  })

  it('a touch tap (navigating away) never fetches the turn', async () => {
    reduce(false)
    render(<Probe />)
    await act(async () => { fireEvent.pointerEnter(screen.getByTestId('brand'), { pointerType: 'touch' }) })
    expect(loads).toHaveLength(0)
  })

  it('reduced motion: never turns, never fetches', async () => {
    reduce(true)
    render(<Probe />)
    await act(async () => { fireEvent.pointerEnter(screen.getByTestId('brand'), { pointerType: 'mouse' }) })
    expect(screen.getByTestId('brand')).toHaveAttribute('data-turning', 'false')
    expect(loads).toHaveLength(0)
  })
})

describe('the sidebar wiring', () => {
  const src = (p) => readFileSync(join(process.cwd(), 'src', p), 'utf8')
  it('NavBar shows the 3D still and turns it on hover', () => {
    const jsx = src('components/NavBar.jsx')
    expect(jsx).toMatch(/import uctLogo from '\.\/brand\/assets\/mark3d-still\.webp'/)
    expect(jsx).toMatch(/onPointerEnter=\{markTurn\.start\}/)
    expect(jsx).toMatch(/<MarkTurn onDone=\{markTurn\.stop\} \/>/)
  })
  it('the still hides while the intro flies its live mark onto it, so there are never two', () => {
    const css = src('components/NavBar.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/:global\(html\[data-intro-mark\]\)\s*\.brandLogo\s*\{[^}]*visibility:\s*hidden/)
  })
  it('the still hides under the turn, so one mark turns rather than two', () => {
    expect(src('components/NavBar.jsx')).toMatch(/className=\{styles\.brandMark\} data-turning=\{String\(markTurn\.on\)\}/)
    const css = src('components/NavBar.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.brandMark\[data-turning='true'\]\s*\.brandLogo\s*\{[^}]*visibility:\s*hidden/)
  })
})
