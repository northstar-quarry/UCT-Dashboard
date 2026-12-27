// Pictures that arrive without a press of a button (2026-12-26): pasted, or dropped as files. pictureDrop.js is the
// one watcher both the report form and a conversation use; what each does with the files is in their own tests
// (ReportPanel.paste.test.jsx, Conversations.more.test.jsx).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DROP_MARK, firstPicture, markDrop, pastedFiles, watchPictures, wordsNameThePicture } from './pictureDrop'

const png = (name = 'shot.png') => new File(['png'], name, { type: 'image/png' })
const pdf = () => new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' })
/** A clipboard as a browser hands it over: words, files, or both. */
const clip = ({ text = '', html = '', files = [] } = {}) => ({
  getData: (kind) => (kind === 'text/plain' ? text : kind === 'text/html' ? html : ''),
  items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
  files,
})
/** Files being dragged from a folder; `types` is what tells a drag of files from a drag of words. */
const carried = (files = [png()], types = ['Files']) => ({ types, files, dropEffect: 'none' })
function fire(el, type, extra = {}) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, extra)
  el.dispatchEvent(e)
  return e
}
/** A panel with a text box and a heading in it, in the page. */
function panel() {
  const el = document.createElement('div')
  el.innerHTML = '<h2>Report a problem</h2><textarea></textarea>'
  document.body.appendChild(el)
  return { el, box: el.querySelector('textarea'), head: el.querySelector('h2') }
}

afterEach(() => { document.body.innerHTML = '' })

describe('what a paste carries', () => {
  it('a picture: the file', () => {
    const file = png()
    expect(pastedFiles(clip({ files: [file] }))).toEqual([file])
  })

  it('⛔ words: nothing, also when a picture rides with them (cells copied from a spreadsheet)', () => {
    expect(pastedFiles(clip({ text: 'The chart froze' }))).toEqual([])
    expect(pastedFiles(clip({ text: 'AAPL\t182.10', files: [png()] }))).toEqual([])
  })

  it('words that only NAME the picture beside them are a paste of the picture ("Copy image" in Firefox, a file copied in a folder)', () => {
    const file = png('chart.png')
    // Firefox: the image, its address as words, and an <img> as HTML
    expect(pastedFiles(clip({ text: 'https://example.com/pictures/chart.png', html: '<img src="https://example.com/pictures/chart.png">', files: [file] }))).toEqual([file])
    expect(pastedFiles(clip({ text: 'data:image/png;base64,AAAA', files: [file] }))).toEqual([file])
    // a folder: the file, and its own name as words
    expect(pastedFiles(clip({ text: 'chart.png', files: [file] }))).toEqual([file])
    // a name the browser changed on the way ("image.png") beside a picture file's name
    const renamed = png('image.png')
    expect(pastedFiles(clip({ text: 'Screenshot 2026-12-26 at 10.04.11.png', files: [renamed] }))).toEqual([renamed])
  })

  it('⛔ a sentence, cells, and an address with no picture stay words', () => {
    expect(pastedFiles(clip({ text: 'Look at chart.png please', files: [png('chart.png')] }))).toEqual([])
    expect(pastedFiles(clip({ text: 'first line\nchart.png', files: [png('chart.png')] }))).toEqual([])
    // one cell that holds an address, copied from a spreadsheet: it comes as a table, and with a picture of the cell
    expect(pastedFiles(clip({ text: 'https://example.com/a.png', html: '<table><tr><td>https://example.com/a.png</td></tr></table>', files: [png()] }))).toEqual([])
    expect(pastedFiles(clip({ text: 'https://example.com/a.png' }))).toEqual([])
    expect(pastedFiles(clip({ text: 'https://example.com/statement', files: [pdf()] }))).toEqual([])
    expect(wordsNameThePicture('', [png()])).toBe(false)
  })

  it('white space alone is not words', () => {
    const file = png()
    expect(pastedFiles(clip({ text: '  \n', files: [file] }))).toEqual([file])
  })

  it('a clipboard without the items list is read from its files; none at all is nothing', () => {
    const file = png()
    expect(pastedFiles({ getData: () => '', files: [file] })).toEqual([file])
    expect(pastedFiles(null)).toEqual([])
    expect(pastedFiles({})).toEqual([])
  })

  it('a clipboard that cannot be read for words is still read for its picture', () => {
    const file = png()
    const odd = { getData: () => { throw new Error('denied') }, items: [{ kind: 'string' }, { kind: 'file', getAsFile: () => file }] }
    expect(pastedFiles(odd)).toEqual([file])
  })
})

describe('the one picture among files', () => {
  it('the first image; without one, the first file (the row then says it is not a picture)', () => {
    const a = png('a.png')
    const b = png('b.png')
    const doc = pdf()
    expect(firstPicture([doc, a, b])).toBe(a)
    expect(firstPicture([doc])).toBe(doc)
    expect(firstPicture([])).toBeNull()
    expect(firstPicture(null)).toBeNull()
  })
})

describe('watching a panel', () => {
  it('a picture pasted in it is handed over, and the browser does nothing more with it', () => {
    const { el, box } = panel()
    const onFiles = vi.fn()
    watchPictures(el, { accepts: () => true, onFiles })
    const file = png()
    const e = fire(box, 'paste', { clipboardData: clip({ files: [file] }) })
    expect(onFiles).toHaveBeenCalledWith([file], 'paste')
    expect(e.defaultPrevented).toBe(true)
  })

  it('a picture it takes is not offered to a listener on the page as well; pasted words still reach it', () => {
    const { el, box } = panel()
    const heard = vi.fn()
    document.addEventListener('paste', heard)
    const stop = watchPictures(el, { accepts: () => true, onFiles: vi.fn() })
    fire(box, 'paste', { clipboardData: clip({ files: [png()] }) })
    expect(heard).not.toHaveBeenCalled()
    fire(box, 'paste', { clipboardData: clip({ text: 'The chart froze' }) })
    expect(heard).toHaveBeenCalledTimes(1)
    document.removeEventListener('paste', heard)
    stop()
  })

  it('⛔ pasted words are the box\'s own: not touched, not handed over', () => {
    const { el, box } = panel()
    const onFiles = vi.fn()
    watchPictures(el, { accepts: () => true, onFiles })
    const e = fire(box, 'paste', { clipboardData: clip({ text: 'The chart froze' }) })
    expect(onFiles).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('a picture pasted while none can be added is left alone', () => {
    const { el, box } = panel()
    const onFiles = vi.fn()
    watchPictures(el, { accepts: () => false, onFiles })
    const e = fire(box, 'paste', { clipboardData: clip({ files: [png()] }) })
    expect(onFiles).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('a paste anywhere else on the page is not ours', () => {
    const { el } = panel()
    const onFiles = vi.fn()
    watchPictures(el, { accepts: () => true, onFiles })
    const other = document.createElement('input')
    document.body.appendChild(other)
    fire(other, 'paste', { clipboardData: clip({ files: [png()] }) })
    expect(onFiles).not.toHaveBeenCalled()
  })

  it('a file dragged over it: said once on the way in, and once when it has left every part of the panel', () => {
    const { el, box, head } = panel()
    const onOver = vi.fn()
    watchPictures(el, { accepts: () => true, onOver })
    const dt = carried()
    expect(fire(el, 'dragenter', { dataTransfer: dt }).defaultPrevented).toBe(true)
    fire(box, 'dragenter', { dataTransfer: dt })           // on to a child: enter fires again
    fire(el, 'dragleave', { dataTransfer: dt })            // and the panel itself is "left"
    const over = fire(box, 'dragover', { dataTransfer: dt })
    expect(over.defaultPrevented).toBe(true)               // or the browser never offers the drop
    expect(dt.dropEffect).toBe('copy')
    fire(head, 'dragenter', { dataTransfer: dt })
    fire(box, 'dragleave', { dataTransfer: dt })
    expect(onOver.mock.calls).toEqual([[true]])            // still over the panel: nothing more was said
    fire(head, 'dragleave', { dataTransfer: dt })
    expect(onOver.mock.calls).toEqual([[true], [false]])
  })

  it('dropped: the files are handed over, the page behind never hears of it, and "over" ends', () => {
    const { el, head } = panel()
    const onFiles = vi.fn()
    const onOver = vi.fn()
    const behind = vi.fn()
    document.addEventListener('drop', behind)
    try {
      watchPictures(el, { accepts: () => true, onFiles, onOver })
      const a = png('a.png')
      const b = png('b.png')
      const dt = carried([a, b])
      fire(head, 'dragenter', { dataTransfer: dt })
      const e = fire(head, 'drop', { dataTransfer: dt })
      expect(onFiles).toHaveBeenCalledWith([a, b], 'drop')
      expect(e.defaultPrevented).toBe(true)
      expect(behind).not.toHaveBeenCalled()
      expect(onOver.mock.calls).toEqual([[true], [false]])
    } finally { document.removeEventListener('drop', behind) }
  })

  it('⛔ where no picture can be added the file is refused, and still never opens in the tab', () => {
    const { el, box } = panel()
    const onFiles = vi.fn()
    const onOver = vi.fn()
    watchPictures(el, { accepts: () => false, onFiles, onOver })
    const dt = carried()
    dt.dropEffect = 'copy'
    fire(box, 'dragenter', { dataTransfer: dt })
    const over = fire(box, 'dragover', { dataTransfer: dt })
    expect(over.defaultPrevented).toBe(true)
    expect(dt.dropEffect).toBe('none')                     // the "no" cursor
    const drop = fire(box, 'drop', { dataTransfer: dt })
    expect(drop.defaultPrevented).toBe(true)               // a browser left to itself opens the file, and the page is gone
    expect(onFiles).not.toHaveBeenCalled()
    expect(onOver).not.toHaveBeenCalled()
  })

  it('it asks each time whether a picture can be added: the answer may change while the file is over it', () => {
    const { el, box } = panel()
    const onOver = vi.fn()
    let open = false
    watchPictures(el, { accepts: () => open, onOver })
    const dt = carried()
    fire(box, 'dragenter', { dataTransfer: dt })
    expect(onOver).not.toHaveBeenCalled()
    open = true
    fire(box, 'dragover', { dataTransfer: dt })
    expect(onOver.mock.calls).toEqual([[true]])
  })

  it('words or a link dragged over it are not ours: nothing is stopped, nothing is said', () => {
    const { el, box } = panel()
    const onFiles = vi.fn()
    const onOver = vi.fn()
    watchPictures(el, { accepts: () => true, onFiles, onOver })
    const dt = carried([], ['text/plain', 'text/uri-list'])
    expect(fire(box, 'dragenter', { dataTransfer: dt }).defaultPrevented).toBe(false)
    expect(fire(box, 'dragover', { dataTransfer: dt }).defaultPrevented).toBe(false)
    expect(fire(box, 'drop', { dataTransfer: dt }).defaultPrevented).toBe(false)
    expect(onFiles).not.toHaveBeenCalled()
    expect(onOver).not.toHaveBeenCalled()
  })

  it('stopping it: nothing is heard any more, and a file that was over it no longer is', () => {
    const { el, box } = panel()
    const onFiles = vi.fn()
    const onOver = vi.fn()
    const stop = watchPictures(el, { accepts: () => true, onFiles, onOver })
    fire(box, 'dragenter', { dataTransfer: carried() })
    stop()
    expect(onOver.mock.calls).toEqual([[true], [false]])
    fire(box, 'paste', { clipboardData: clip({ files: [png()] }) })
    expect(fire(box, 'drop', { dataTransfer: carried() }).defaultPrevented).toBe(false)
    expect(onFiles).not.toHaveBeenCalled()
  })

  it('⛔ it listens on the panel alone: never on the document or the window', () => {
    const { el } = panel()
    const onDocument = vi.spyOn(document, 'addEventListener')
    const onWindow = vi.spyOn(window, 'addEventListener')
    const stop = watchPictures(el, { accepts: () => true })
    expect(onDocument).not.toHaveBeenCalled()
    expect(onWindow).not.toHaveBeenCalled()
    stop()
    onDocument.mockRestore()
    onWindow.mockRestore()
  })

  it('with nothing to watch it does nothing, and can still be stopped', () => {
    expect(() => watchPictures(null, { accepts: () => true })()).not.toThrow()
  })
})

describe('the mark a panel carries while a file is over it', () => {
  it('is put on and taken off', () => {
    const { el } = panel()
    markDrop(el, true)
    expect(el.hasAttribute(DROP_MARK)).toBe(true)
    markDrop(el, false)
    expect(el.hasAttribute(DROP_MARK)).toBe(false)
    expect(() => markDrop(null, true)).not.toThrow()
  })
})
