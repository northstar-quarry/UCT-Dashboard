// The picture row of the report panel (Release 3 spec B3, B4): PictureRow.jsx. The capture itself is a stand-in
// here (shot/pageShot.test.js covers it); these tests are about what the member sees, when, and what Send gets.
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const shot = vi.hoisted(() => ({
  takePageShot: vi.fn(), preloadPageShot: vi.fn(), normalizeChosen: vi.fn(), flattenPicture: vi.fn(), shotErrors: vi.fn(),
}))
const preview = vi.hoisted(() => ({ props: null }))
vi.mock('./shot/pageShot', () => shot)
vi.mock('./shot/shotPolicy', async (original) => ({ ...(await original()), noteShot: vi.fn() }))
vi.mock('./PicturePreview', async () => {
  const { createElement } = await vi.importActual('react')
  return { default: (props) => { preview.props = props; return createElement('div', { 'data-testid': 'preview' }) } }
})

import PictureRow from './PictureRow'
import { addBox } from './pictureBoxes'
import { noteShot } from './shot/shotPolicy'

const TAKING = 'Taking a picture of this page…'
const ADDED = 'A picture of this page was added. You can view it or remove it.'
const RETAKEN = 'Picture taken again. Your marks were cleared.'
const SLOW = 'The picture took too long. Try again or choose one.'
const UNAVAILABLE = 'A picture of this page isn’t available in this browser. You can choose one instead.'
const BAD_FILE = 'That file isn’t a picture we can use. Choose a PNG, JPEG or WebP.'

const pageBlob = () => new Blob(['page'], { type: 'image/webp' })
const picture = (extra = {}) => ({
  ok: true, blob: pageBlob(), type: 'image/webp', width: 1440, height: 900, ms: 640, copyMs: 300,
  masked: { amounts: 2, always: 1 }, hideAmounts: true, ...extra,
})
/** A capture that answers when the test says so. `h.shots` is every capture asked for, oldest first. */
function heldShots() {
  const h = { shots: [] }
  shot.takePageShot.mockImplementation((opts) => new Promise((resolve) => { h.shots.push({ opts, answer: resolve }) }))
  return h
}
/** The capture's code is still on its way; the function returned says it has arrived. */
function lateCode() {
  const waiting = []
  shot.preloadPageShot.mockImplementation(() => new Promise((resolve) => { waiting.push(resolve) }))
  return () => { while (waiting.length) waiting.pop()() }
}
const tick = (ms = 0) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms)
  await vi.advanceTimersByTimeAsync(0)
})
const answer = async (held, result, n = held.shots.length - 1) => {
  await act(async () => { held.shots[n].answer(result); await vi.advanceTimersByTimeAsync(0) })
}

const row = () => document.querySelector('[data-picture-row]')
const inner = () => row().firstElementChild
const state = () => row().getAttribute('data-state')
/** 64 px: the row carries its tall mark. */
const isTall = () => inner().hasAttribute('data-grown')
const said = () => within(row()).getAllByRole('status').map((s) => s.textContent).filter(Boolean)
const add = () => screen.getByRole('button', { name: 'Add a picture' })
const thisPage = () => screen.getByRole('button', { name: 'Picture of this page' })
const choose = () => screen.getByRole('button', { name: 'Choose a picture' })
const viewBtn = () => screen.getByRole('button', { name: 'View the picture' })
const removeBtn = () => screen.getByRole('button', { name: 'Remove the picture' })
const hideSwitch = () => screen.getByRole('switch', { name: 'Hide my amounts' })
const fileInput = () => row().querySelector('[data-picture-file]')
const words = () => screen.getByRole('textbox', { name: 'What went wrong?' })
const marks = () => [...row().querySelectorAll('[data-picture-thumb] [data-tool]')]
const outerKeys = vi.fn()
let urls

/** The row as the panel holds it: beside the text box, on the automatic path unless the test says otherwise. */
function mount(props = {}) {
  const ref = createRef()
  const onChange = vi.fn()
  const onRemoved = vi.fn()
  const typed = { at: 0 }
  const ui = (more = {}) => (
    <div onKeyDown={outerKeys}>
      <textarea aria-label="What went wrong?" />
      <PictureRow ref={ref} mode="auto" tall typedAt={() => typed.at} onChange={onChange} onRemoved={onRemoved} {...props} {...more} />
    </div>
  )
  const view = render(ui())
  return { ref, onChange, onRemoved, typed, set: (more) => view.rerender(ui(more)), unmount: view.unmount }
}
/** The automatic picture, taken and shown. */
async function withAutoPicture(props = {}, result = picture()) {
  const held = heldShots()
  const m = mount(props)
  await tick(40)
  await answer(held, result)
  return { ...m, held }
}
/** A picture the member asked for by button. */
async function withManualPicture(result = picture()) {
  const held = heldShots()
  const m = mount({ mode: 'button', tall: false })
  fireEvent.click(add())
  fireEvent.click(thisPage())
  await tick(0)
  await answer(held, result)
  return { ...m, held }
}
/** Marks the picture in the preview (the stand-in hands the row its new boxes) and closes it. */
async function markInPreview(tool = 'hide') {
  fireEvent.click(viewBtn())
  await tick(0)
  act(() => { preview.props.onChange(addBox(preview.props.state, tool, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })) })
  act(() => { preview.props.onClose() })
  await tick(0)
}

beforeAll(async () => {
  // the two lazy chunks are in the module cache before any test turns the clock off
  await import('./shot/pageShot')
  await import('./PicturePreview')
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  preview.props = null
  outerKeys.mockReset()
  noteShot.mockReset()
  shot.takePageShot.mockReset().mockResolvedValue(picture())
  shot.preloadPageShot.mockReset().mockResolvedValue(undefined)
  shot.normalizeChosen.mockReset().mockResolvedValue({ blob: new Blob(['chosen'], { type: 'image/webp' }), type: 'image/webp', width: 800, height: 600 })
  shot.flattenPicture.mockReset().mockImplementation(async (blob, list) => (list && list.length ? new Blob(['flat'], { type: 'image/webp' }) : blob))
  shot.shotErrors.mockReset().mockReturnValue(0)
  urls = { made: [], gone: [] }
  URL.createObjectURL = vi.fn((blob) => { const u = `blob:picture-${urls.made.length + 1}`; urls.made.push([u, blob]); return u })
  URL.revokeObjectURL = vi.fn((u) => { urls.gone.push(u) })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete URL.createObjectURL
  delete URL.revokeObjectURL
  document.documentElement.removeAttribute('data-privacy')
  document.documentElement.removeAttribute('data-sheet-docked')
  vi.restoreAllMocks()
})

describe('the automatic picture, second by second (B4)', () => {
  it('t = 0: the row is tall, with the empty frame and "Taking a picture of this page…"; focus stays in the text box', async () => {
    const held = heldShots()
    mount()
    words().focus()
    expect(state()).toBe('taking')
    expect(isTall()).toBe(true)
    expect(within(row()).getByText(TAKING)).toBeTruthy()
    expect(inner().querySelector('[aria-hidden="true"]')).toBeTruthy()          // the frame says nothing
    expect(within(row()).queryByRole('button')).toBeNull()                      // no Cancel: nobody asked for it
    expect(said()).toEqual([])
    // its code is being fetched; nothing is taken yet
    await tick(0)
    expect(shot.preloadPageShot).toHaveBeenCalled()
    expect(held.shots).toHaveLength(0)
    expect(state()).toBe('taking')
    expect(document.activeElement).toBe(words())
  })

  it('t = 0.15 s: the capture starts two frames after first paint, once its code is here; amounts hidden', async () => {
    const held = heldShots()
    const { typed } = mount()
    await tick(0)
    expect(held.shots).toHaveLength(0)             // the code is here; the panel has not painted twice yet
    await tick(40)
    expect(held.shots).toHaveLength(1)
    const { opts } = held.shots[0]
    expect(opts).toMatchObject({ hideAmounts: true, manual: false, skipRight: 0 })
    expect(opts.signal).toBeInstanceOf(AbortSignal)
    expect(opts.signal.aborted).toBe(false)
    // t = 0.3 s: the same row; the capture can ask when the member last typed, so typing is never held up
    typed.at = 1234
    expect(opts.typedAt()).toBe(1234)
    expect(state()).toBe('taking')
    expect(said()).toEqual([])
  })

  it('code that arrives late, inside 3 s, still takes the picture', async () => {
    const arrive = lateCode()
    const held = heldShots()
    mount()
    await tick(2000)
    expect(held.shots).toHaveLength(0)
    expect(state()).toBe('taking')
    await act(async () => { arrive(); await vi.advanceTimersByTimeAsync(40) })
    expect(held.shots).toHaveLength(1)
  })

  it('about 1 s: the thumbnail, the label, View, Remove and the switch; said once, to screen readers; focus not moved', async () => {
    const { held, onChange } = await (async () => {
      const h = heldShots()
      const m = mount()
      words().focus()
      await tick(40)
      await answer(h, picture({ ms: 640 }))
      return { ...m, held: h }
    })()
    expect(held.shots).toHaveLength(1)
    expect(state()).toBe('ready')
    expect(isTall()).toBe(true)
    const thumb = row().querySelector('[data-picture-thumb]')
    expect(thumb.querySelector('img').getAttribute('src')).toBe('blob:picture-1')
    expect(within(row()).getByText('Picture of this page')).toBeTruthy()
    expect(viewBtn().textContent).toBe('View')
    expect(removeBtn().textContent).toBe('Remove')
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    expect(said()).toEqual([ADDED])
    expect(within(row()).queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(words())
    // this device took it in time: remembered (C1)
    expect(noteShot.mock.calls).toEqual([[{ ms: 640, ok: true }]])
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'page', hidden: true, attached: true })
  })

  it('start + 2 s, copy not finished: "Add a picture", no message, and the stop is remembered', async () => {
    const { onChange } = await withAutoPicture({}, { ok: false, reason: 'slow' })
    expect(state()).toBe('button')
    expect(add()).toBeTruthy()
    expect(said()).toEqual([])
    expect(isTall()).toBe(true)
    expect(noteShot.mock.calls).toEqual([[{ ms: 2000, ok: false }]])
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'slow', hidden: true, attached: false })
  })

  it('start + 4 s, no picture: "Add a picture", no message, and the stop is remembered', async () => {
    await withAutoPicture({}, { ok: false, reason: 'timeout' })
    expect(state()).toBe('button')
    expect(said()).toEqual([])
    expect(isTall()).toBe(true)
    expect(noteShot.mock.calls).toEqual([[{ ms: 4000, ok: false }]])
  })

  it('its code has not arrived 3 s after first paint: "Add a picture", nothing remembered, and nothing starts later', async () => {
    const arrive = lateCode()
    const held = heldShots()
    const { onChange } = mount()
    await tick(2999)
    expect(state()).toBe('taking')
    await tick(1)
    expect(state()).toBe('button')
    expect(said()).toEqual([])
    expect(noteShot).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'none', hidden: true, attached: false })
    await act(async () => { arrive(); await vi.advanceTimersByTimeAsync(2000) })
    expect(held.shots).toHaveLength(0)
    expect(state()).toBe('button')
  })

  it('⛔ Send before the picture is ready: the capture is stopped, nothing goes, nothing is said, nothing remembered', async () => {
    const held = heldShots()
    const { ref } = mount()
    await tick(40)
    let going
    act(() => { going = ref.current.forSend() })
    expect(held.shots[0].opts.signal.aborted).toBe(true)
    expect(going).toEqual({ shot: 'none', picture: null })
    expect(state()).toBe('button')
    // a picture that still arrives is thrown away
    await answer(held, picture())
    expect(state()).toBe('button')
    expect(row().querySelector('[data-picture-thumb]')).toBeNull()
    expect(said()).toEqual([])
    expect(noteShot).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('Send before its code has even arrived: no capture is ever started', async () => {
    const arrive = lateCode()
    const held = heldShots()
    const { ref } = mount()
    await tick(500)
    act(() => { expect(ref.current.forSend()).toEqual({ shot: 'none', picture: null }) })
    await act(async () => { arrive(); await vi.advanceTimersByTimeAsync(1000) })
    expect(held.shots).toHaveLength(0)
    expect(state()).toBe('button')
  })

  it('an automatic picture that fails any other way says nothing either', async () => {
    await withAutoPicture({}, { ok: false, reason: 'error' })
    expect(state()).toBe('button')
    expect(said()).toEqual([])
    expect(noteShot).not.toHaveBeenCalled()
    cleanup()
    await withAutoPicture({}, { ok: false, reason: 'unsupported' })
    expect(state()).toBe('button')
    expect(said()).toEqual([])
    expect(noteShot).not.toHaveBeenCalled()
  })
})

describe('⛔ the row never shifts on the automatic path', () => {
  it('it is tall in every state: taking, ready, the two buttons, taking again, after Remove', async () => {
    const { held } = await withAutoPicture()
    expect([state(), isTall()]).toEqual(['ready', true])
    fireEvent.click(hideSwitch())
    await tick(0)
    expect([state(), isTall()]).toEqual(['taking', true])
    await answer(held, picture({ hideAmounts: false }))
    fireEvent.click(removeBtn())
    expect([state(), isTall()]).toEqual(['button', true])
    fireEvent.click(add())
    expect([state(), isTall()]).toEqual(['menu', true])
  })

  it('and where this browser cannot make one at all', async () => {
    await withAutoPicture({}, { ok: false, reason: 'unsupported' })
    expect([state(), isTall()]).toEqual(['button', true])
  })

  it('the button path starts short and grows once, on the member\'s own press', async () => {
    mount({ mode: 'button', tall: false })
    await tick(0)
    expect([state(), isTall()]).toEqual(['button', false])
    await tick(5000)
    expect(isTall()).toBe(false)                     // nothing grows by itself
    fireEvent.click(add())
    expect(isTall()).toBe(true)
    fireEvent.keyDown(thisPage(), { key: 'Escape' })
    expect([state(), isTall()]).toEqual(['button', true])     // and it never shrinks back
  })
})

describe('until the server has said whether a picture may be taken (ruling R3-3)', () => {
  it('the frame shows and nothing is taken; a yes inside 3 s starts the capture', async () => {
    const held = heldShots()
    const { set } = mount({ mode: 'button', pending: true })
    await tick(1000)
    expect(state()).toBe('taking')
    expect(held.shots).toHaveLength(0)
    set({ mode: 'auto', pending: false })
    await tick(40)
    expect(held.shots).toHaveLength(1)
  })

  it('no answer in 3 s: "Add a picture"; an answer after that starts nothing', async () => {
    const held = heldShots()
    const { set } = mount({ mode: 'button', pending: true })
    await tick(3000)
    expect(state()).toBe('button')
    expect(said()).toEqual([])
    set({ mode: 'auto', pending: false })
    await tick(1000)
    expect(held.shots).toHaveLength(0)
    expect(state()).toBe('button')
  })

  it('a no: the button, and nothing is taken', async () => {
    const held = heldShots()
    const { set } = mount({ mode: 'button', pending: true })
    await tick(200)
    set({ mode: 'button', pending: false })
    expect(state()).toBe('button')
    await tick(4000)
    expect(held.shots).toHaveLength(0)
  })
})

describe('"Add a picture": the two buttons', () => {
  it('pressing it swaps the row, in place, for "Picture of this page" and "Choose a picture"; focus goes to the first', () => {
    mount({ mode: 'button', tall: false })
    add().focus()
    fireEvent.click(add())
    expect(state()).toBe('menu')
    expect(screen.queryByRole('button', { name: 'Add a picture' })).toBeNull()
    expect(within(row()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Picture of this page', 'Choose a picture'])
    expect(within(row()).getByText('You see it before anything is sent.')).toBeTruthy()
    expect(document.activeElement).toBe(thisPage())
  })

  it('Escape swaps back, puts focus on "Add a picture", and is not passed on to the panel', () => {
    mount({ mode: 'button', tall: false })
    add().focus()
    fireEvent.click(add())
    fireEvent.keyDown(thisPage(), { key: 'Escape' })
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(add())
    expect(outerKeys).not.toHaveBeenCalled()
    // any other key is the panel's to hear, and so is Escape once the two buttons are gone
    fireEvent.keyDown(add(), { key: 'Escape' })
    expect(outerKeys).toHaveBeenCalledTimes(1)
  })

  it('focus leaving the row swaps back too', () => {
    mount({ mode: 'button', tall: false })
    add().focus()
    fireEvent.click(add())
    act(() => { choose().focus() })
    expect(state()).toBe('menu')                    // still inside the row
    act(() => { words().focus() })
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(words())
  })

  it('"Picture of this page": the same frame and line, with Cancel; no 2 s rule', async () => {
    const held = heldShots()
    mount({ mode: 'button', tall: false })
    add().focus()
    fireEvent.click(add())
    fireEvent.click(thisPage())
    await tick(0)
    expect(held.shots).toHaveLength(1)
    expect(held.shots[0].opts).toMatchObject({ manual: true, hideAmounts: true })
    expect(state()).toBe('taking')
    expect(within(row()).getByText(TAKING)).toBeTruthy()
    const cancel = within(row()).getByRole('button', { name: 'Cancel' })
    expect(document.activeElement).toBe(cancel)
    await answer(held, picture({ ms: 3100 }))
    expect(state()).toBe('ready')
    expect(document.activeElement).toBe(viewBtn())
    expect(noteShot.mock.calls).toEqual([[{ ms: 3100, ok: true }]])
  })

  it('stopped at 8 s: "The picture took too long. Try again or choose one.", said politely, and remembered', async () => {
    await withManualPicture({ ok: false, reason: 'timeout' })
    expect(state()).toBe('button')
    expect(said()).toEqual([SLOW])
    expect(within(row()).queryByRole('alert')).toBeNull()
    expect(noteShot.mock.calls).toEqual([[{ ms: 8000, ok: false }]])
    // the line goes when the member presses again
    fireEvent.click(add())
    expect(said()).toEqual([])
  })

  it('Cancel stops the capture and puts the button back, with focus on it; a late picture is thrown away', async () => {
    const held = heldShots()
    mount({ mode: 'button', tall: false })
    add().focus()
    fireEvent.click(add())
    fireEvent.click(thisPage())
    await tick(0)
    fireEvent.click(within(row()).getByRole('button', { name: 'Cancel' }))
    expect(held.shots[0].opts.signal.aborted).toBe(true)
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(add())
    await answer(held, picture())
    expect(state()).toBe('button')
    expect(said()).toEqual([])
    expect(noteShot).not.toHaveBeenCalled()
  })
})

describe('the picture, ready', () => {
  it('the thumbnail opens the preview but is not a control for keyboards or screen readers: View is', async () => {
    await withAutoPicture()
    const thumb = row().querySelector('[data-picture-thumb]')
    expect(thumb.getAttribute('aria-hidden')).toBe('true')
    expect(thumb.tabIndex).toBe(-1)
    expect(within(row()).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['View the picture', 'Remove the picture'])
    fireEvent.click(thumb)
    await tick(0)
    expect(screen.getByTestId('preview')).toBeTruthy()
    expect(preview.props).toMatchObject({ url: 'blob:picture-1', width: 1440, height: 900 })
    expect(preview.props.returnFocusTo.current).toBe(viewBtn())
    act(() => { preview.props.onClose() })
    expect(screen.queryByTestId('preview')).toBeNull()
  })

  it('the member\'s marks are drawn on the thumbnail at once, and stay when the preview closes', async () => {
    await withAutoPicture()
    fireEvent.click(viewBtn())
    await tick(0)
    act(() => { preview.props.onChange(addBox(preview.props.state, 'hide', { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })) })
    expect(marks()).toHaveLength(1)
    expect(marks()[0].getAttribute('data-tool')).toBe('hide')
    expect(marks()[0].style.left).toBe('10%')
    expect(marks()[0].style.top).toBe('20%')
    expect(marks()[0].style.width).toBe('30%')
    expect(marks()[0].style.height).toBe('40%')
    act(() => { preview.props.onClose() })
    expect(marks()).toHaveLength(1)
  })

  it('Remove on the automatic picture: the button comes back with focus, and it is remembered with the draft', async () => {
    const { onRemoved, onChange, ref } = await withAutoPicture()
    removeBtn().focus()
    fireEvent.click(removeBtn())
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(add())
    expect(onRemoved.mock.calls).toEqual([[true]])
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'removed', hidden: true, attached: false })
    expect(urls.gone).toEqual(['blob:picture-1'])               // the picture's address is taken back
    expect(said()).toEqual([])
    act(() => { expect(ref.current.forSend()).toEqual({ shot: 'removed', picture: null }) })
  })

  it('Remove on a picture the member asked for is not remembered (the next panel may take one by itself)', async () => {
    const { onRemoved } = await withManualPicture()
    fireEvent.click(removeBtn())
    expect(state()).toBe('button')
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('removed earlier in this page session: none is taken by itself, and the row keeps its height', async () => {
    const held = heldShots()
    const { ref, onChange } = mount({ removed: true })
    await tick(5000)
    expect(held.shots).toHaveLength(0)
    expect([state(), isTall()]).toEqual(['button', true])
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'removed', hidden: true, attached: false })
    act(() => { expect(ref.current.forSend()).toEqual({ shot: 'removed', picture: null }) })
    // the member can still ask for one
    fireEvent.click(add())
    fireEvent.click(thisPage())
    await tick(0)
    expect(held.shots).toHaveLength(1)
  })

  it('closing the panel stops a capture and takes the picture\'s address back', async () => {
    const held = heldShots()
    const first = mount()
    await tick(40)
    first.unmount()
    expect(held.shots[0].opts.signal.aborted).toBe(true)
    const second = await withAutoPicture()
    second.unmount()
    expect(urls.gone).toEqual(['blob:picture-1'])
  })
})

describe('"Hide my amounts"', () => {
  it('is on every time, and turning it off takes the picture again showing them; focus stays on the switch', async () => {
    const { held, onChange } = await withAutoPicture()
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    hideSwitch().focus()
    fireEvent.click(hideSwitch())
    await tick(0)
    expect(held.shots).toHaveLength(2)
    expect(held.shots[1].opts).toMatchObject({ hideAmounts: false, manual: true })
    expect(state()).toBe('taking')
    expect(isTall()).toBe(true)
    // the switch has left the row for now: focus waits on Cancel, never on the page behind
    expect(document.activeElement).toBe(within(row()).getByRole('button', { name: 'Cancel' }))
    await answer(held, picture({ hideAmounts: false }))
    expect(state()).toBe('ready')
    expect(hideSwitch().getAttribute('aria-checked')).toBe('false')
    expect(document.activeElement).toBe(hideSwitch())
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'page', hidden: false, attached: true })
    expect(said()).toEqual([ADDED])                  // said like the first one; there were no marks to lose
    // and on again
    fireEvent.click(hideSwitch())
    await tick(0)
    expect(held.shots[2].opts).toMatchObject({ hideAmounts: true, manual: true })
  })

  it('⛔ a retake clears the member\'s marks and says so', async () => {
    const { held } = await withAutoPicture()
    await markInPreview('hide')
    expect(marks()).toHaveLength(1)
    fireEvent.click(hideSwitch())
    await tick(0)
    await answer(held, picture({ hideAmounts: false }))
    expect(marks()).toHaveLength(0)
    expect(said()).toEqual([RETAKEN])
  })

  it('a retake that is cancelled leaves no picture, and the report says the member removed it', async () => {
    const { held, ref, onRemoved } = await withAutoPicture()
    fireEvent.click(hideSwitch())
    await tick(0)
    fireEvent.click(within(row()).getByRole('button', { name: 'Cancel' }))
    expect(held.shots[1].opts.signal.aborted).toBe(true)
    expect(state()).toBe('button')
    act(() => { expect(ref.current.forSend()).toEqual({ shot: 'removed', picture: null }) })
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('⛔ privacy mode: the switch is on and locked, with "On, as in your privacy setting." beside it', async () => {
    document.documentElement.setAttribute('data-privacy', 'on')
    const { held } = await withAutoPicture()
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    expect(hideSwitch().disabled).toBe(true)
    expect(within(row()).getByText('On, as in your privacy setting.')).toBeTruthy()
    fireEvent.click(hideSwitch())
    await tick(0)
    expect(held.shots).toHaveLength(1)
  })

  it('⛔ privacy mode switched on over a picture that shows amounts: it is taken again, hidden', async () => {
    const { held } = await withAutoPicture()
    fireEvent.click(hideSwitch())
    await tick(0)
    await answer(held, picture({ hideAmounts: false }))
    expect(hideSwitch().getAttribute('aria-checked')).toBe('false')
    expect(within(row()).queryByText('On, as in your privacy setting.')).toBeNull()
    await act(async () => {
      document.documentElement.setAttribute('data-privacy', 'on')
      await vi.advanceTimersByTimeAsync(0)
    })
    await tick(0)
    expect(held.shots).toHaveLength(3)
    expect(held.shots[2].opts).toMatchObject({ hideAmounts: true, manual: true })
    await answer(held, picture({ hideAmounts: true }))
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    expect(hideSwitch().disabled).toBe(true)
  })
})

describe('"Choose a picture"', () => {
  it('asks the device for one PNG, JPEG or WebP file', () => {
    mount({ mode: 'button', tall: false })
    expect(fileInput().getAttribute('accept')).toBe('image/png,image/jpeg,image/webp')
    expect(fileInput().multiple).toBe(false)
    expect(fileInput().hidden).toBe(true)
    const open = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    fireEvent.click(add())
    fireEvent.click(choose())
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.instances[0]).toBe(fileInput())
  })

  it('the file is redrawn before it is shown: "Your picture", View and Remove, and no switch', async () => {
    const { ref, onChange } = mount({ mode: 'button', tall: false })
    const file = new File(['raw'], 'holiday.png', { type: 'image/png' })
    fireEvent.click(add())
    fireEvent.change(fileInput(), { target: { files: [file] } })
    await tick(0)
    expect(shot.normalizeChosen).toHaveBeenCalledWith(file)
    expect(state()).toBe('ready')
    expect(isTall()).toBe(true)
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    expect(viewBtn()).toBeTruthy()
    expect(removeBtn()).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'chosen', hidden: false, attached: true })
    // what Send gets is the redrawn picture, never the file as it came
    let going
    act(() => { going = ref.current.forSend() })
    expect(going).toMatchObject({ shot: 'chosen', picture: { hidden: false, source: 'chosen', width: 800, height: 600 } })
    const flat = await going.picture.flat
    expect(flat).not.toBe(file)
    expect(await flat.text()).toBe('chosen')
    expect(noteShot).not.toHaveBeenCalled()
  })

  it('a file that is not a picture we can use: a quiet line, and nothing attached', async () => {
    shot.normalizeChosen.mockResolvedValue(null)
    const { onChange } = mount({ mode: 'button', tall: false })
    fireEvent.click(add())
    fireEvent.change(fileInput(), { target: { files: [new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' })] } })
    await tick(0)
    expect(state()).toBe('button')
    expect(said()).toEqual([BAD_FILE])
    expect(within(row()).queryByRole('alert')).toBeNull()
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'none', hidden: true, attached: false })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('the picker closed with nothing chosen changes nothing', async () => {
    mount({ mode: 'button', tall: false })
    fireEvent.click(add())
    fireEvent.change(fileInput(), { target: { files: [] } })
    await tick(0)
    expect(shot.normalizeChosen).not.toHaveBeenCalled()
    expect(state()).toBe('menu')
  })

  it('a chosen picture replaces a picture of the page', async () => {
    const { onChange } = await withAutoPicture()
    fireEvent.change(fileInput(), { target: { files: [new File(['raw'], 'a.png', { type: 'image/png' })] } })
    await tick(0)
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    expect(onChange).toHaveBeenLastCalledWith({ shot: 'chosen', hidden: false, attached: true })
    expect(urls.gone).toEqual(['blob:picture-1'])
  })
})

describe('where this browser cannot make a picture of the page (C6)', () => {
  it('asked for by button: it says so, politely, and from then on the press opens the file picker at once', async () => {
    const { held, ref } = await withManualPicture({ ok: false, reason: 'unsupported' })
    expect(state()).toBe('button')
    expect(said()).toEqual([UNAVAILABLE])
    expect(within(row()).queryByRole('alert')).toBeNull()
    expect(noteShot).not.toHaveBeenCalled()
    act(() => { expect(ref.current.forSend()).toEqual({ shot: 'unavailable', picture: null }) })
    const open = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    fireEvent.click(add())
    expect(open).toHaveBeenCalledTimes(1)
    expect(state()).toBe('button')                  // no two buttons: there is only one way left
    expect(held.shots).toHaveLength(1)
  })

  it('found out by the automatic picture: silent then, said once on the member\'s first press', async () => {
    await withAutoPicture({}, { ok: false, reason: 'unsupported' })
    expect(said()).toEqual([])
    const open = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    fireEvent.click(add())
    expect(open).toHaveBeenCalledTimes(1)
    expect(said()).toEqual([UNAVAILABLE])
    expect(state()).toBe('button')
  })

  it('a capture that throws once may be tried again; after the second "Picture of this page" is no longer offered', async () => {
    shot.shotErrors.mockReturnValue(1)
    const { held } = await withManualPicture({ ok: false, reason: 'error' })
    expect(said()).toEqual([SLOW])
    fireEvent.click(add())
    expect(state()).toBe('menu')                    // still offered
    shot.shotErrors.mockReturnValue(2)
    fireEvent.click(thisPage())
    await tick(0)
    await answer(held, { ok: false, reason: 'error' })
    expect(said()).toEqual([UNAVAILABLE])
    const open = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    fireEvent.click(add())
    expect(open).toHaveBeenCalledTimes(1)
    expect(state()).toBe('button')
    expect(noteShot).not.toHaveBeenCalled()
  })
})

describe('what Send gets (forSend)', () => {
  it('a picture of the page: its word, whether amounts are hidden, its size, and the flattened bytes', async () => {
    const { ref, held } = await withAutoPicture()
    let going
    act(() => { going = ref.current.forSend() })
    expect(going).toMatchObject({ shot: 'page', picture: { hidden: true, source: 'page', width: 1440, height: 900 } })
    // no marks: the bytes are the picture's own
    expect(await going.picture.flat).toBe(held.shots.length ? shot.flattenPicture.mock.calls[0][0] : null)
    expect(shot.flattenPicture.mock.calls[0][1]).toEqual([])
  })

  it('⛔ with a Hide box the bytes are the FLATTENED picture, made when the preview closes', async () => {
    const { ref } = await withAutoPicture()
    shot.flattenPicture.mockClear()
    fireEvent.click(viewBtn())
    await tick(0)
    act(() => { preview.props.onChange(addBox(preview.props.state, 'hide', { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })) })
    expect(shot.flattenPicture).not.toHaveBeenCalled()          // not while the member is still marking
    act(() => { preview.props.onClose() })
    await tick(0)
    expect(shot.flattenPicture).toHaveBeenCalledTimes(1)
    const [blob, boxes] = shot.flattenPicture.mock.calls[0]
    expect(await blob.text()).toBe('page')
    expect(boxes).toEqual([{ id: 1, tool: 'hide', x: 0.1, y: 0.2, w: 0.3, h: 0.4 }])
    let going
    act(() => { going = ref.current.forSend() })
    expect(await (await going.picture.flat).text()).toBe('flat')
    expect(shot.flattenPicture).toHaveBeenCalledTimes(1)        // Send found it ready
  })

  it('⛔ a flattened picture that cannot be made is null (the picture never goes without its boxes)', async () => {
    const { ref } = await withAutoPicture()
    shot.flattenPicture.mockImplementation(async (blob, list) => (list.length ? null : blob))
    await markInPreview('hide')
    let going
    act(() => { going = ref.current.forSend() })
    expect(await going.picture.flat).toBeNull()
    shot.flattenPicture.mockRejectedValue(new Error('no canvas'))
    await markInPreview('highlight')
    act(() => { going = ref.current.forSend() })
    expect(await going.picture.flat).toBeNull()
  })

  it('a picture showing amounts says so', async () => {
    const { held, ref } = await withAutoPicture()
    fireEvent.click(hideSwitch())
    await tick(0)
    await answer(held, picture({ hideAmounts: false }))
    let going
    act(() => { going = ref.current.forSend() })
    expect(going.picture.hidden).toBe(false)
  })

  it('after Send nothing starts by itself any more', async () => {
    const held = heldShots()
    const { ref, set } = mount({ mode: 'button', pending: true })
    await tick(100)
    act(() => { ref.current.forSend() })
    set({ mode: 'auto', pending: false })
    await tick(1000)
    expect(held.shots).toHaveLength(0)
  })
})

describe('while the report is being sent, or waits to be sent', () => {
  it('the row shows what goes and takes no press: no View, no Remove, no switch', async () => {
    const { set } = await withAutoPicture()
    set({ locked: true })
    expect(state()).toBe('ready')
    expect(within(row()).getByText('Picture of this page')).toBeTruthy()
    expect(within(row()).queryByRole('button', { name: 'View the picture' })).toBeNull()
    expect(within(row()).queryByRole('button', { name: 'Remove the picture' })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(row().querySelector('[data-picture-thumb]'))
    await tick(0)
    expect(screen.queryByTestId('preview')).toBeNull()
  })

  it('with no picture, "Add a picture" says it is off and does nothing, and no picture is taken by itself', async () => {
    const held = heldShots()
    mount({ locked: true })
    await tick(1000)
    expect(held.shots).toHaveLength(0)
    expect(add().getAttribute('aria-disabled')).toBe('true')
    expect(add().disabled).toBe(false)              // it can still hold focus
    fireEvent.click(add())
    expect(state()).toBe('button')
  })

  it('a picture that came back with a waiting report is shown, and none is taken', async () => {
    const held = heldShots()
    const seed = { blob: new Blob(['kept'], { type: 'image/webp' }), width: 1200, height: 800, source: 'page', hidden: true }
    const { ref } = mount({ mode: 'auto', seed, locked: true })
    await tick(1000)
    expect(held.shots).toHaveLength(0)
    expect(state()).toBe('ready')
    expect(row().querySelector('[data-picture-thumb] img').getAttribute('src')).toBe('blob:picture-1')
    expect(urls.made[0][1]).toBe(seed.blob)
    let going
    act(() => { going = ref.current.forSend() })
    expect(going).toMatchObject({ shot: 'page', picture: { hidden: true, source: 'page', width: 1200, height: 800 } })
  })
})

describe('a panel docked on the right', () => {
  it('tells the capture how wide it is, so the picture stops at its left edge', async () => {
    const held = heldShots()
    document.documentElement.setAttribute('data-sheet-docked', '')
    const had = Object.getOwnPropertyDescriptor(window, 'innerWidth')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
    const ref = createRef()
    render(
      <div data-sheet-panel="" ref={(el) => { if (el) el.getBoundingClientRect = () => ({ left: 594, top: 0, width: 430, height: 768 }) }}>
        <PictureRow ref={ref} mode="auto" tall />
      </div>,
    )
    await tick(40)
    expect(held.shots[0].opts.skipRight).toBe(430)
    if (had) Object.defineProperty(window, 'innerWidth', had)
  })
})
