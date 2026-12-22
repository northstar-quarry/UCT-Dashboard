// The Desk video rail's ticker popup, loaded on demand (TickerPopupDoor.jsx).
//   D1 until the chunk lands: the same trigger (name, text, classes), and nothing moves when the real one lands
//   D2 a press on the placeholder opens the popup once it lands: one press, not two
//   D3 a press the member moved away from is not carried out; a held focus is handed over
//   D4 a failed load never reloads the page; the next press asks again and opens
//   D5 a pressed chip whose file a deploy removed raises the app's "new version" toast; offline it does not
//   D6 warmed first, the real trigger is there on the first frame
//   D7 the popup's stylesheet is imported statically, before the rail's own (equal specificity: the later one wins)
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'

const opened = vi.fn()
const Stub = ({ sym, as: Tag = 'span', className, children }) => (
  <Tag data-real="" className={className} aria-label={`View chart for ${sym}`} onClick={() => opened(sym)}>{children}</Tag>
)
vi.mock('../../../../hooks/useTickerTags', () => ({ default: () => ({ getTag: (s) => (s === 'TAGD' ? 'green' : null) }) }))
const announce = vi.hoisted(() => vi.fn())
vi.mock('../../../../lib/reloadGuard', async (orig) => ({ ...(await orig()), announceUpdateRequired: announce }))

const placeholder = () => document.querySelector('[data-ticker-placeholder]')
const real = () => document.querySelector('[data-real]')
const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1000) }) }
const stale = () => new TypeError('Failed to fetch dynamically imported module')

let mod
let release
beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()   // a fresh door: a loaded module is kept for the life of the page
  mod = await import('./TickerPopupDoor')
  const landed = new Promise((resolve) => { release = () => resolve({ default: Stub }) })
  mod.tickerPopupLoader.load = vi.fn(() => landed)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); opened.mockClear(); announce.mockClear() })
const chip = (sym = 'GH') => { const Door = mod.default; return <Door sym={sym} className="sym">{sym}</Door> }

describe('TickerPopupDoor', () => {
  it('D1 the placeholder is the trigger, tag dot included, and the real one replaces it', async () => {
    render(chip('TAGD'))
    expect(placeholder().tagName).toBe('BUTTON')
    expect(placeholder()).toHaveAccessibleName('View chart for TAGD')
    expect(placeholder()).toHaveTextContent('TAGD')
    expect(placeholder().className).toMatch(/trigger.* sym$/)
    expect(placeholder().querySelector('span')).toBeTruthy()
    release()
    await flush()
    expect(placeholder()).toBeNull()
    expect(real()).toHaveAccessibleName('View chart for TAGD')
    expect(opened).not.toHaveBeenCalled()   // landing alone is no press
  })

  it('D2 a press on the placeholder is carried out once, when the popup lands', async () => {
    render(chip())
    fireEvent.click(placeholder())
    expect(opened).not.toHaveBeenCalled()
    release()
    await flush()
    expect(opened.mock.calls).toEqual([['GH']])
  })

  it('D3 a press the member moved away from is dropped', async () => {
    render(<div>{chip()}<input aria-label="other" /></div>)
    fireEvent.click(placeholder())
    act(() => { screen.getByLabelText('other').focus() })
    release()
    await flush()
    expect(real()).toBeTruthy()
    expect(opened).not.toHaveBeenCalled()
    expect(screen.getByLabelText('other')).toHaveFocus()
  })

  it('D3 a held focus moves to the real trigger', async () => {
    render(chip())
    act(() => { placeholder().focus() })
    release()
    await flush()
    expect(real()).toHaveFocus()
    expect(opened).not.toHaveBeenCalled()
  })

  it('D4 a failed load keeps the chip and the page; the next press loads and opens it', async () => {
    const errs = vi.spyOn(console, 'error').mockImplementation(() => {})
    mod.tickerPopupLoader.load = vi.fn(() => Promise.reject(stale()))
    render(chip())
    await flush()
    expect(mod.tickerPopupLoader.load.mock.calls.length).toBeGreaterThanOrEqual(2)   // asked again in place
    expect(placeholder()).toBeTruthy()
    expect(announce).not.toHaveBeenCalled()   // nobody pressed it
    mod.tickerPopupLoader.load = vi.fn(() => Promise.resolve({ default: Stub }))
    fireEvent.click(placeholder())
    await flush()
    expect(opened.mock.calls).toEqual([['GH']])
    expect(errs.mock.calls.some((c) => /navigation/i.test(String(c[0]?.message || c[0])))).toBe(false)   // no reload
  })

  it.each([[true, 1], [false, 0]])('D5 pressed and still not loading, online %s: %i toast', async (online, toasts) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
    mod.tickerPopupLoader.load = vi.fn(() => Promise.reject(stale()))
    render(chip())
    await flush()
    fireEvent.click(placeholder())
    await flush()
    expect(announce).toHaveBeenCalledTimes(toasts)
    expect(placeholder()).toBeTruthy()
    expect(opened).not.toHaveBeenCalled()
  })

  it('D6 warmed first, the first frame is the real trigger', async () => {
    const warm = mod.warmTickerPopup()
    await act(async () => { await Promise.resolve(); release(); await warm })
    render(chip())
    expect(real()).toBeTruthy()
    expect(placeholder()).toBeNull()
  })

  it('a warm that fails never rejects', async () => {
    mod.tickerPopupLoader.load = vi.fn(() => Promise.reject(stale()))
    const warm = mod.warmTickerPopup()
    await flush()
    await expect(warm).resolves.toBeUndefined()
  })

  it('D7 the popup stylesheet is static, and the rail imports the door before its own stylesheet', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8')
    expect(read('TickerPopupDoor.jsx')).toMatch(/^import \w+ from '[./]+\/components\/TickerPopup\.module\.css'$/m)
    const rail = read('NoteVideoRails.jsx')
    const doorAt = rail.indexOf("from './TickerPopupDoor'")
    expect(doorAt).toBeGreaterThan(-1)
    expect(rail.indexOf("from './NoteVideoRails.module.css'")).toBeGreaterThan(doorAt)
  })
})
