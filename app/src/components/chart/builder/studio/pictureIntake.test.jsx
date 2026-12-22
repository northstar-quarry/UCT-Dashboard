// A picture gets into the conversation three ways (the picker, a paste, a drop), is shown before it is sent, and a
// file that cannot be read is explained in one sentence and never attached (member-experience audit 2026-12-21, item 12).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import {
  PICTURE_TYPES, PICTURE_MAX_BYTES, PICTURE_ACCEPT, PICTURE_UNREADABLE, pictureProblem, pastedPictureFile, dragHoldsFile,
  droppedFile, takePicture, pictureThumb, pictureBody,
} from '../authoring/picturePick'
import PictureTray from './PictureTray'
import IndicatorStudio from './IndicatorStudio'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const png = (name = 'setup.png') => new File([PNG], name, { type: 'image/png' })
const sized = (name, type, size) => ({ name, type, size })
const ANSWER = { ok: true, disposition: 'answer', turn: 'patch', notUnderstood: [], unavailable: [], reply: 'It is a ribbon.',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] } }

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('why a file is not attached', () => {
  it.each(PICTURE_TYPES.map((t) => [t]))('a %s the door can read has no problem', (type) => {
    expect(pictureProblem(sized('a', type, 1024))).toBeNull()
    expect(pictureProblem(sized('a', type.toUpperCase(), PICTURE_MAX_BYTES))).toBeNull()      // exactly at the limit, any capitals
  })

  it.each([
    ['notes.pdf', 'application/pdf'], ['chart.svg', 'image/svg+xml'], ['photo.heic', 'image/heic'], ['scan.tiff', 'image/tiff'],
    ['clip.mp4', 'video/mp4'], ['mystery', ''],
  ])('%s (%s) is named as not a picture it can read, with the kinds that are', (name, type) => {
    const p = pictureProblem(sized(name, type, 2048))
    expect(p.code).toBe('type')
    expect(p.text).toBe(`“${name}” is not a picture the UCT Agent can read, so it was not attached. Use a PNG, JPEG, GIF or WebP picture, such as a screenshot.`)
  })

  it('a picture over the size the door reads says its size, the limit, and what to do', () => {
    const p = pictureProblem(sized('whole-screen.png', 'image/png', PICTURE_MAX_BYTES + 1))
    expect(p.code).toBe('size')
    expect(p.text).toBe('“whole-screen.png” is 5.1 MB, and the UCT Agent reads pictures up to 5 MB, so it was not attached. Crop it to the indicator, or save it smaller, then attach it again.')
    expect(pictureProblem(sized('huge.jpg', 'image/jpeg', 23.4 * 1024 * 1024)).text).toMatch(/^“huge\.jpg” is 23 MB, and/)
  })

  it('an empty file and no file at all are said plainly', () => {
    expect(pictureProblem(sized('blank.png', 'image/png', 0))).toEqual({ code: 'empty', text: '“blank.png” is empty, so it was not attached.' })
    expect(pictureProblem(null)).toEqual({ code: 'empty', text: PICTURE_UNREADABLE })
  })

  it('a long file name is shortened in the sentence, and a nameless file is "That file"', () => {
    const long = `${'a'.repeat(60)}.bmp`
    expect(pictureProblem(sized(long, 'image/bmp', 10)).text.startsWith(`“${'a'.repeat(37)}...” is not a picture`)).toBe(true)
    expect(pictureProblem(sized('', 'text/plain', 10)).text.startsWith('That file is not a picture')).toBe(true)
  })

  it('a file the browser fails to read says so and asks for another try; a good one is the picture', async () => {
    class Fails { readAsDataURL() { this.onerror() } }
    expect(await takePicture(png(), Fails)).toEqual({ picture: null, problem: 'That file could not be read as a picture. Try attaching it again.' })
    const got = await takePicture(png('ok.png'))
    expect(got.problem).toBe('')
    expect(got.picture).toMatchObject({ name: 'ok.png', media_type: 'image/png' })
    // a refused file is never read at all
    let read = 0
    class Counts { readAsDataURL() { read += 1 } }
    expect((await takePicture(sized('x.pdf', 'application/pdf', 5), Counts)).picture).toBeNull()
    expect(read).toBe(0)
  })

  it('CONTROL the wire is still the server\'s to refuse: what it is handed, it sends', () => {
    expect(pictureBody({ media_type: 'image/tiff', data: 'AAAA' })).toEqual({ media_type: 'image/tiff', data: 'AAAA' })
    expect(PICTURE_ACCEPT).toBe('image/png,image/jpeg,image/gif,image/webp')
  })
})

describe('what a paste and a drop carry', () => {
  const clip = ({ text = '', files = [], items = [] } = {}) => ({ getData: (t) => (t === 'text/plain' ? text : ''), files, items })

  it('a pasted screenshot is the picture', () => {
    const f = png()
    expect(pastedPictureFile(clip({ files: [f] }))).toBe(f)
    expect(pastedPictureFile(clip({ items: [{ kind: 'file', getAsFile: () => f }] }))).toBe(f)
  })

  it('pasted words win over a picture of them, and a paste with neither is left alone', () => {
    expect(pastedPictureFile(clip({ text: 'close > ema(20)', files: [png()] }))).toBeNull()
    expect(pastedPictureFile(clip({ text: '   ', files: [png()] }))).not.toBeNull()
    expect(pastedPictureFile(clip({}))).toBeNull()
    expect(pastedPictureFile(clip({ files: [new File(['x'], 'a.txt', { type: 'text/plain' })] }))).toBeNull()
    expect(pastedPictureFile(null)).toBeNull()
  })

  it('a drag is taken only when it holds a file; the drop is its first file, whatever its kind', () => {
    expect(dragHoldsFile({ types: ['Files'] })).toBe(true)
    expect(dragHoldsFile({ types: ['text/plain', 'text/uri-list'] })).toBe(false)
    expect(dragHoldsFile(null)).toBe(false)
    const pdf = new File(['x'], 'a.pdf', { type: 'application/pdf' })
    expect(droppedFile({ files: [pdf, png()] })).toBe(pdf)
    expect(droppedFile({ files: [] })).toBeNull()
  })
})

describe('the preview', () => {
  it('shows the picture itself, its name and Remove', () => {
    const onRemove = vi.fn()
    render(<PictureTray picture={{ name: 'setup.png', media_type: 'image/png', data: 'AAAA' }} onRemove={onRemove} />)
    const thumb = screen.getByTestId('create-indicator-picture-thumb')
    expect(thumb.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(thumb.getAttribute('alt')).toBe('Preview of setup.png')
    expect(screen.getByTestId('create-indicator-picture').textContent).toBe('Picture: setup.png Remove. Every number read from it is listed as an assumption you can change.')
    fireEvent.click(screen.getByTestId('create-indicator-picture-remove'))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('draws nothing as a preview for a type that is not a picture the door reads, and nothing at all with nothing to say', () => {
    expect(pictureThumb({ media_type: 'text/html', data: 'AAAA' })).toBe('')
    expect(pictureThumb({ media_type: 'image/png', data: '' })).toBe('')
    expect(pictureThumb(null)).toBe('')
    const { container } = render(<PictureTray />)
    expect(container.textContent).toBe('')
  })

  it('on the touch tier Remove is a full tap target (jsdom applies no media query: the rule itself is held)', () => {
    const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'PictureTray.module.css'), 'utf8')
    const touch = [...css.matchAll(/@media \(max-width: 1024px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n')
    expect(/\.remove \{([^}]*)\}/.exec(touch)[1]).toMatch(/min-height: var\(--tap-min, 44px\)/)
    // the preview is a fixed small square, so it fits beside the words at 390, 820 and 1200 alike
    expect(/\.thumb \{([^}]*)\}/.exec(css)[1]).toMatch(/width: 56px; height: 56px/)
    expect(/\.words \{([^}]*)\}/.exec(css)[1]).toMatch(/min-width: 0/)
  })
})

describe('in the studio', () => {
  function mount() {
    const calls = []
    const converse = vi.fn(async (args) => { calls.push(args); return ANSWER })
    render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}}
      onClose={() => {}} converse={converse} />)
    return { calls }
  }
  const box = () => screen.getByTestId('create-indicator-input')
  const dock = () => screen.getByTestId('create-indicator')
  const attached = () => waitFor(() => expect(screen.getByTestId('create-indicator-picture-thumb')).toBeTruthy())

  it('a screenshot pasted into the box is attached, previewed and sent with the turn', async () => {
    const { calls } = mount()
    await act(async () => { fireEvent.paste(box(), { clipboardData: { getData: () => '', files: [png('pasted.png')], items: [] } }) })
    await attached()
    expect(screen.getByTestId('create-indicator-picture').textContent).toMatch(/^Picture: pasted\.png/)
    expect(screen.getByTestId('create-indicator-picture-thumb').getAttribute('src')).toMatch(/^data:image\/png;base64,/)
    fireEvent.change(box(), { target: { value: 'build this' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    expect(calls[0].image).toMatchObject({ media_type: 'image/png', name: 'pasted.png' })
    expect(screen.queryByTestId('create-indicator-picture')).toBeNull()
  })

  it('CONTROL pasted words are not taken as a picture', async () => {
    mount()
    const e = { clipboardData: { getData: () => 'mark the breakouts', files: [png()], items: [] } }
    expect(fireEvent.paste(box(), e)).toBe(true)                              // not prevented: the box takes the words
    await act(async () => {})
    expect(screen.queryByTestId('create-indicator-picture')).toBeNull()
  })

  it('a picture dropped on the conversation is attached, and the conversation shows it will take it', async () => {
    mount()
    const dt = { types: ['Files'], files: [png('dropped.png')] }
    expect(fireEvent.dragOver(dock(), { dataTransfer: dt })).toBe(false)      // prevented: the browser will not open the file
    expect(dock().getAttribute('data-picture-drop')).toBe('true')
    await act(async () => { fireEvent.drop(dock(), { dataTransfer: dt }) })
    await attached()
    expect(dock().getAttribute('data-picture-drop')).toBeNull()
    expect(screen.getByTestId('create-indicator-picture').textContent).toMatch(/^Picture: dropped\.png/)
  })

  it('CONTROL dragged text is none of the dock\'s business', () => {
    mount()
    expect(fireEvent.dragOver(dock(), { dataTransfer: { types: ['text/plain'], files: [] } })).toBe(true)
    expect(dock().getAttribute('data-picture-drop')).toBeNull()
  })

  it('a file that cannot be read is explained and not attached; the picture already there stays', async () => {
    mount()
    const input = screen.getByTestId('create-indicator-picture-input')
    await act(async () => { fireEvent.change(input, { target: { files: [new File(['%PDF'], 'report.pdf', { type: 'application/pdf' })] } }) })
    const said = () => screen.getByTestId('create-indicator-picture-problem')
    expect(said().textContent).toBe('“report.pdf” is not a picture the UCT Agent can read, so it was not attached. Use a PNG, JPEG, GIF or WebP picture, such as a screenshot.')
    expect(said().getAttribute('role')).toBe('alert')
    expect(screen.queryByTestId('create-indicator-picture')).toBeNull()
    expect(screen.getByTestId('create-indicator-send').disabled).toBe(true)   // nothing to send
    // a good picture clears the sentence
    await act(async () => { fireEvent.change(input, { target: { files: [png('good.png')] } }) })
    await attached()
    expect(screen.queryByTestId('create-indicator-picture-problem')).toBeNull()
    // a bad drop afterwards explains itself and leaves the good picture attached
    const big = new File([PNG], 'big.png', { type: 'image/png' })
    Object.defineProperty(big, 'size', { value: PICTURE_MAX_BYTES * 2 })
    await act(async () => { fireEvent.drop(dock(), { dataTransfer: { types: ['Files'], files: [big] } }) })
    expect(said().textContent).toMatch(/^“big\.png” is 10 MB, and the UCT Agent reads pictures up to 5 MB/)
    expect(screen.getByTestId('create-indicator-picture').textContent).toMatch(/^Picture: good\.png/)
    // Remove takes the picture and the sentence away
    fireEvent.click(screen.getByTestId('create-indicator-picture-remove'))
    expect(screen.queryByTestId('create-indicator-picture')).toBeNull()
    expect(screen.queryByTestId('create-indicator-picture-problem')).toBeNull()
  })
})
