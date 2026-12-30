// A watcher of sizes, or of what is on screen, belongs to the window the piece stands in: a board's widget can have one of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { createPortal } from 'react-dom'
import useFitColumns from './fitColumns'
import { watchSight, watchSize } from './watchers'

const made = []
const Watcher = (from) => class { constructor(fn, how) { Object.assign(this, { fn, how, from, on: [] }); made.push(this) } observe(el) { this.on.push(el) } disconnect() { this.off = true } }
let other
beforeEach(() => {
  made.length = 0
  for (const kind of ['ResizeObserver', 'IntersectionObserver']) vi.stubGlobal(kind, Watcher('the page'))
  other = document.body.appendChild(document.createElement('iframe')).contentWindow
  other.ResizeObserver = other.IntersectionObserver = Watcher('its own window')
})
afterEach(() => { cleanup(); other.frameElement.remove(); vi.unstubAllGlobals() })

describe('what is watched', () => {
  it('is watched by the window it stands in, and on the page by the page', () => {
    const [there, here] = [other.document, document].map((doc) => doc.body.appendChild(doc.createElement('div')))
    const said = vi.fn()
    const stop = watchSize(there, said)
    watchSize([here, null], said)
    watchSight(there, said, { threshold: .6 })
    expect(made.map((w) => [w.from, w.on, w.how])).toEqual([['its own window', [there], undefined], ['the page', [here], undefined], ['its own window', [there], { threshold: .6 }]])
    made[0].fn('new size')
    expect(said).toHaveBeenCalledWith('new size')
    stop()
    expect(made.map((w) => !!w.off)).toEqual([true, false, false])
    here.remove()
  })
  it('nothing to watch, or a browser without such a watcher: no size is told, and what is on screen cannot be told', () => {
    expect(() => watchSize([], () => {})()).not.toThrow()
    delete other.IntersectionObserver
    vi.stubGlobal('IntersectionObserver', undefined)
    expect(watchSight(other.document.body, () => {})).toBe(null)
    expect(made).toEqual([])
  })
  it('a table leaves out columns by the size of the window it is in', () => {
    const COLUMNS = [{ key: 'symbol' }, { key: 'risk' }]
    function Table() {
      const box = useRef(null)
      const { shown } = useFitColumns(box, COLUMNS, ['risk'])
      return <div ref={box}><table data-shown={shown.map((c) => c.key).join()} /></div>
    }
    render(createPortal(<Table />, other.document.body))
    const table = other.document.querySelector('table')
    expect(made.map((w) => w.from)).toEqual(['its own window'])
    Object.defineProperty(table, 'offsetWidth', { get: () => (table.dataset.shown.includes('risk') ? 700 : 400) })
    Object.defineProperty(table.parentElement, 'clientWidth', { value: 480 })
    act(() => made[0].fn())
    expect(table.dataset.shown).toBe('symbol')
  })
})

describe('every piece of the Journal', () => {
  const ROOT = resolve(globalThis.process.cwd(), 'src/pages/journal-2-0')
  const makes = (code) => /new\s+(?:window\.|globalThis\.)?(?:Resize|Intersection)Observer\b/.test(code.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ''))
  it('takes its watchers from here', () => {
    const files = readdirSync(ROOT, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => /\.jsx?$/.test(f) && !/\.test\.|testkit|__tests__|testing\//.test(f))
    expect(files.length).toBeGreaterThan(500)
    expect(files.filter((f) => makes(readFileSync(resolve(ROOT, f), 'utf8')))).toEqual([])
  })
  it('CONTROL: one made by hand is seen, the word in a comment is not', () => {
    expect([makes('const ro = new ResizeObserver(read)'), makes('new window.IntersectionObserver(f)'), makes('// new ResizeObserver(read)')]).toEqual([true, true, false])
  })
})
