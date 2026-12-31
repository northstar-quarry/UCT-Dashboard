// Today's share captures (owner 2026-12-02): one card or "Today's moves" as a clean PNG.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { cardFilename, cleanClone, buildCardClone, captureCard } from './todayCapture'
import CardCapture from './CardCapture'

vi.mock('modern-screenshot', () => ({
  domToBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
}))

afterEach(() => { cleanup(); document.body.innerHTML = '' })

const card = () => {
  const el = document.createElement('section')
  el.setAttribute('data-capture-root', '')
  el.setAttribute('data-highlight', '')
  el.id = 'today-panel-p1'
  el.innerHTML = `
    <div><span>% above 50-day</span><button data-snapshot-skip="">ⓘ</button><span data-default="">UCT</span></div>
    <div data-snapshot-skip=""><button>⋯</button></div>
    <div role="menu">settings</div>
    <svg><g data-testid="panel-cursor"><line/></g><g aria-hidden="true"><rect/><text>1:42</text></g><path d="M0 0"/></svg>
    <b>36.9%</b>`
  document.body.appendChild(el)
  return el
}

describe('todayCapture', () => {
  it('names the file by what and when', () => {
    expect(cardFilename('pct_above_50sma', '2026-12-02')).toBe('uct-breadth-pct-above-50sma-2026-12-02.png')
    expect(cardFilename("Today's moves", null, new Date(2026, 11, 2))).toBe('uct-breadth-today-s-moves-2026-12-02.png')
  })

  it('a clone carries no controls, menus, cursor, hover mark or ids — and the live card is untouched', () => {
    const el = card()
    const c = cleanClone(el.cloneNode(true))
    expect(c.querySelector('[data-snapshot-skip]')).toBeNull()
    expect(c.querySelector('[role="menu"]')).toBeNull()
    expect(c.querySelector('[data-default]')).toBeNull()
    expect(c.querySelector('[data-testid="panel-cursor"]')).toBeNull()
    expect(c.querySelector('g[aria-hidden="true"]')).toBeNull()
    expect(c.hasAttribute('data-highlight')).toBe(false)
    expect(c.id).toBe('')
    expect(c.textContent).toContain('36.9%')
    expect(c.querySelector('path')).not.toBeNull()
    expect(el.querySelector('[data-snapshot-skip]')).not.toBeNull()
  })

  it('frames the card off-screen with the brand line, and removes the frame after the capture', async () => {
    const el = card()
    const { holder } = buildCardClone(el, { now: new Date('2026-12-30T19:13:00Z') })
    expect(holder.getAttribute('style')).toContain('-100000px')
    expect(holder.textContent).toContain('UCT Intelligence')
    expect(holder.lastChild.firstChild.textContent).toBe('UCT Intelligence  ·  Breadth')
    expect(holder.lastChild.lastChild.textContent).toBe('Dec 30, 2026  ·  2:13 PM ET')
    holder.remove()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300 })
    const out = await captureCard(el, { filename: 'x.png' })
    expect(out.filename).toBe('x.png')
    expect(out.blob.size).toBeGreaterThan(0)
    expect(document.querySelector('[data-today-capture]')).toBeNull()
    vi.restoreAllMocks()
  })
})

describe('CardCapture', () => {
  it('the camera opens the snapshot panel over its own card, with copy and download', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300 })
    render(
      <section data-capture-root="">
        <span>Health</span>
        <CardCapture label="Health chart" filename="h.png" />
      </section>,
    )
    fireEvent.click(screen.getByTestId('card-capture'))
    const dialog = screen.getByRole('dialog', { name: 'Health chart' })
    await waitFor(() => expect(dialog).toHaveTextContent('Copy image'))
    expect(dialog).toHaveTextContent('Download PNG')
    vi.restoreAllMocks()
  })
})

describe('todayCapture · the two fixes (owner 2026-12-02: wrong colors / no fill, and Today\'s moves piled up)', () => {
  it('renames ids in the copy and every url(#…) that points at them — the split clip and the fades keep working', async () => {
    const { renameIds } = await import('./todayCapture')
    const box = document.createElement('div')
    box.innerHTML = `<svg><defs><linearGradient id="g1u0"></linearGradient><clipPath id="g1hi0"></clipPath></defs>
      <path fill="url(#g1u0)" clip-path="url(#g1hi0)"/><path style="fill: url(&quot;#g1u0&quot;)"/><path fill="url(#other)"/></svg>`
    renameIds(box)
    const [grad] = box.querySelectorAll('linearGradient')
    const [clip] = box.querySelectorAll('clipPath')
    expect(grad.id).not.toBe('g1u0')
    const [p1, p2, p3] = box.querySelectorAll('path')
    expect(p1.getAttribute('fill')).toBe(`url(#${grad.id})`)
    expect(p1.getAttribute('clip-path')).toBe(`url(#${clip.id})`)
    expect(p2.getAttribute('style')).toContain(`url(#${grad.id})`)
    expect(p3.getAttribute('fill')).toBe('url(#other)')
  })

  it('a subgrid row is frozen to its parent\'s pixel columns (less its own padding), each cell pinned by its area', async () => {
    const { freezeSubgrids } = await import('./todayCapture')
    const live = document.createElement('ul')
    live.innerHTML = '<li><span>name</span><span>value</span><span>change</span><span>bar</span></li>'
    const copy = live.cloneNode(true)
    const styleOf = n => {
      if (n === live) return { gridTemplateColumns: '160px 200px 70px 50px', columnGap: '14px' }
      if (n.tagName === 'LI') return { gridTemplateColumns: 'subgrid', gridTemplateAreas: '"label track value change"', paddingLeft: '8px', paddingRight: '8px' }
      return { gridColumnStart: ['label', 'value', 'change', 'track'][Array.from(n.parentElement.children).indexOf(n)] }
    }
    freezeSubgrids(live, copy, styleOf)
    const row = copy.querySelector('li')
    expect(row.style.gridTemplateColumns).toBe('152px 200px 70px 42px')
    expect(row.style.columnGap).toBe('14px')
    expect(Array.from(row.children).map(c => c.style.gridColumn)).toEqual(['1', '3', '4', '2'])
  })
})

describe('todayCapture · Today\'s moves as a floating card (owner 2026-12-02: "like the charts")', () => {
  it('a card drawn flat inside the rail gets its surface and corners back; a list card fits its rows', () => {
    const el = card()
    const flat = buildCardClone(el, { fit: true, cs: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)', getPropertyValue: () => ' #1a1c22 ' }) })
    const c = flat.holder.firstChild
    expect(c.style.getPropertyValue('background-color')).toBe('rgb(26, 28, 34)')
    expect(c.style.getPropertyValue('border-radius')).toBe('16px')
    expect(c.style.height).toBe('auto')
    flat.holder.remove()
    const solid = buildCardClone(el, { cs: () => ({ backgroundColor: 'rgb(26, 28, 34)' }) })
    expect(solid.holder.firstChild.style.getPropertyValue('border-radius')).toBe('16px')   // one frame for every picture (2026-12-30)
    solid.holder.remove()
  })
})

describe('todayCapture · the compass on the brand line (owner 2026-12-02)', () => {
  it('leads the brand line, just inside the card\'s left edge', () => {
    const el = card()
    const { holder, markRoot } = buildCardClone(el)
    const strip = holder.lastChild
    const mark = strip.firstChild.firstChild
    expect(mark.hasAttribute('data-capture-mark')).toBe(true)
    expect(mark.querySelector('svg')).not.toBeNull()
    expect(strip.style.paddingLeft).toBe('8px')
    expect(strip.textContent).toContain('UCT Intelligence')
    markRoot?.unmount()
    holder.remove()
  })
})

describe('todayCapture · the frame is the PAGE color (owner 2026-12-02: the brand line looked inside Today\'s moves)', () => {
  it('skips a container that shares the card\'s color (the rail) and frames on the Today page itself', () => {
    const tab = document.createElement('div')
    tab.setAttribute('data-testid', 'today-tab')
    tab.style.backgroundColor = 'rgb(14, 15, 18)'
    const rail = document.createElement('div')
    rail.style.backgroundColor = 'rgb(26, 28, 34)'
    const el = document.createElement('section')
    el.style.backgroundColor = 'rgb(26, 28, 34)'
    rail.appendChild(el)
    tab.appendChild(rail)
    document.body.appendChild(tab)
    const { holder } = buildCardClone(el, {})
    expect(holder.style.getPropertyValue('background-color')).toBe('rgb(14, 15, 18)')
    holder.remove()
  })
})

describe('todayCapture · share polish (owner 2026-12-02)', () => {
  it('reveals capture-only marks and drops menu arrows; the brand line keeps no site', () => {
    const el = card()
    el.insertAdjacentHTML('beforeend', '<svg data-snapshot-skip=""><path/></svg><svg><text data-capture-only="" style="display:none">Prior</text></svg>')
    const { holder, markRoot } = buildCardClone(el)
    const c = holder.firstChild
    expect(c.querySelector('[data-capture-only]').style.getPropertyValue('display')).toBe('inline')
    expect(c.querySelectorAll('svg[data-snapshot-skip]')).toHaveLength(0)
    expect(holder.lastChild.textContent).toContain('Breadth')
    expect(holder.lastChild.textContent).not.toMatch(/\.com/)
    markRoot?.unmount()
    holder.remove()
  })
})
