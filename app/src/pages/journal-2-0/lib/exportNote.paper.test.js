// What a picture and a print of a note look like: the picture lies on the ground the note has on the screen, a print is dark ink on
// white paper whatever the theme, and only the note that was asked for is printed.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

const mockDomToBlob = vi.fn()
vi.mock('modern-screenshot', () => ({ domToBlob: (...args) => mockDomToBlob(...args) }))
vi.mock('../../../lib/saveFile', () => ({ saveFile: vi.fn(async () => {}) }))

import { exportNoteAsPng, groundOf, onPaper, pickSafeScale, printNote } from './exportNote'

const put = (html) => { document.body.innerHTML = html }
const at = (sel) => document.querySelector(sel)
const marks = () => [...document.querySelectorAll('[data-printing]')].map((n) => n.id)
const around = () => [...document.querySelectorAll('[data-print-around]')].map((n) => n.id || n.tagName.toLowerCase())

beforeEach(() => { mockDomToBlob.mockReset(); mockDomToBlob.mockResolvedValue(new Blob(['x'.repeat(50000)])) })
afterEach(() => {
  window.dispatchEvent(new Event('afterprint')) // whatever a test left printing
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
  document.head.querySelectorAll('style[data-test]').forEach((n) => n.remove())
  vi.restoreAllMocks()
})

describe('the size of the picture', () => {
  it('is asked for in whole pixels, as a canvas has them', () => {
    const probe = vi.fn(() => true)
    pickSafeScale(819.5, 2955.49, probe)
    expect(probe).toHaveBeenCalledWith(1639, 5910)
  })
})

describe('the ground of the picture', () => {
  it('is the nearest one behind the note that is not see-through', () => {
    put('<div style="background-color: rgb(20, 20, 24)"><div style="background-color: rgba(255, 255, 255, 0.04)"><div id="note"></div></div></div>')
    expect(groundOf(at('#note'))).toBe('rgb(20, 20, 24)')
  })
  it('is the page\'s own where nothing is painted', () => {
    put('<div id="note"></div>')
    expect(groundOf(at('#note'))).toBe('Canvas')
  })
  it('is handed to the picture: a light theme gives a light picture', async () => {
    put('<div style="background-color: rgb(255, 253, 247)"><div id="note"></div></div>')
    await exportNoteAsPng(at('#note'), 'Plan')
    expect(mockDomToBlob.mock.calls[0][1].backgroundColor).toBe('rgb(255, 253, 247)')
  })
  it('the page\'s tools and the scroll bars of a list are not in it', async () => {
    put('<div id="note"></div>')
    await exportNoteAsPng(at('#note'), 'Plan')
    const { filter, onCloneEachNode } = mockDomToBlob.mock.calls[0][1]
    const el = document.createElement('div')
    expect(filter(el)).toBe(true)
    el.setAttribute('data-export-exclude', '')
    expect(filter(el)).toBe(false)
    const list = document.createElement('div')
    list.style.overflowX = 'visible'
    list.style.overflowY = 'auto'
    onCloneEachNode(list)
    expect([list.style.overflowX, list.style.overflowY]).toEqual(['visible', 'hidden'])
  })
})

describe('printing', () => {
  const TWO = '<main id="page"><section id="left"><article id="one" data-print-root="">One</article></section><section id="right"><article id="two" data-print-root="">Two</article></section></main>'

  it('marks the note it was given, and everything that holds it, for the time of the print', async () => {
    put(TWO)
    const seen = []
    vi.spyOn(window, 'print').mockImplementation(() => seen.push([marks(), around(), document.body.className]))
    await printNote(at('#two'))
    expect(seen).toEqual([[['two'], ['html', 'body', 'page', 'right'], 'uct-print-note']])
    window.dispatchEvent(new Event('afterprint'))
    expect([marks(), around(), document.body.className]).toEqual([[], [], ''])
  })

  it('without one it prints the note that is open', async () => {
    put(TWO)
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    await printNote()
    expect(marks()).toEqual(['one'])
    expect(print).toHaveBeenCalledTimes(1)
  })

  it('is on white paper in a dark theme too, and the note gets its own look back', async () => {
    document.documentElement.setAttribute('data-theme', 'oled')
    put('<div style="background-color: rgb(0, 0, 0)"><article id="one" class="column" data-print-root="">One</article></div>')
    const before = at('#one').outerHTML
    vi.spyOn(window, 'print').mockImplementation(() => {})
    await printNote(at('#one'))
    expect(at('#one')).toHaveAttribute('data-theme', 'light')
    expect(document.documentElement).toHaveAttribute('data-theme', 'oled')
    window.dispatchEvent(new Event('afterprint'))
    expect(at('#one').outerHTML).toBe(before)
  })

  it('a card with a chart keeps the colours of the screen, since its canvas is drawn in them; one with words does not', () => {
    const sheet = document.createElement('style')
    sheet.setAttribute('data-test', '')
    sheet.textContent = '[data-theme="light"] { --set-text: rgb(30, 30, 30); }'
    document.head.appendChild(sheet)
    put(`<div style="background-color: rgb(0, 0, 0)"><article id="one">
      <div id="chart" data-widget-embed-view="chart" style="--set-text: rgb(240, 240, 240)"><canvas></canvas></div>
      <div id="words" data-widget-embed-view="tickerCard"><p>137.42</p></div></article></div>`)
    const off = onPaper(at('#one'))
    expect(at('#chart').style.backgroundColor).toBe('rgb(0, 0, 0)')
    expect(at('#chart').style.getPropertyValue('--set-text')).toBe('rgb(240, 240, 240)')
    expect(at('#words').getAttribute('style')).toBeNull()
    off()
    expect(at('#chart').getAttribute('style')).toBe('--set-text: rgb(240, 240, 240)')
  })
})
