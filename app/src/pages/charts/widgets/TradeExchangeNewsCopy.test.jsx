import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './tradeExchangeNewsCopy'

// ⛔ owner 12-27 "copy headline stopped working sometimes": a widget in a pop-out window is a
// portal, so this module's globals are the MAIN tab's. The copy must run in the clicked
// element's own window and document, never the main tab's unfocused one.

/** A stand-in for an element living in another (pop-out) window. */
function foreignEl({ writeText, execOk = true }) {
  const appended = []
  const doc = {
    body: { appendChild: (n) => appended.push(n) },
    activeElement: null,
    createElement: () => ({ value: '', style: {}, setAttribute() {}, select() {}, remove() {} }),
    execCommand: vi.fn(() => execOk),
  }
  doc.defaultView = { navigator: { clipboard: writeText ? { writeText } : undefined } }
  return { el: { ownerDocument: doc }, doc, appended }
}

describe('copyText runs in the clicked element’s own window', () => {
  const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  afterEach(() => {
    if (realClipboard) Object.defineProperty(navigator, 'clipboard', realClipboard)
    else delete navigator.clipboard
  })
  function mainClipboard(writeText) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  }

  it('writes through the pop-out window’s clipboard, not the main tab’s', async () => {
    const main = vi.fn(() => Promise.reject(new Error('Document is not focused.')))
    mainClipboard(main)
    const own = vi.fn(() => Promise.resolve())
    const { el } = foreignEl({ writeText: own })
    await expect(copyText('NVDA beats', el)).resolves.toBe(true)
    expect(own).toHaveBeenCalledWith('NVDA beats')
    expect(main).not.toHaveBeenCalled()
  })

  it('falls back to the legacy copy in the pop-out’s OWN document', async () => {
    const execSpy = vi.fn(() => true)
    const hadExec = 'execCommand' in document
    const realExec = document.execCommand
    document.execCommand = execSpy
    const { el, doc, appended } = foreignEl({ writeText: vi.fn(() => Promise.reject(new Error('blocked'))) })
    await expect(copyText('AAPL', el)).resolves.toBe(true)
    expect(doc.execCommand).toHaveBeenCalledWith('copy')
    expect(appended[0].value).toBe('AAPL')
    expect(execSpy).not.toHaveBeenCalled()
    if (hadExec) document.execCommand = realExec
    else delete document.execCommand
  })

  it('reports false (never throws) when both paths are refused', async () => {
    const { el } = foreignEl({ writeText: undefined, execOk: false })
    await expect(copyText('x', el)).resolves.toBe(false)
  })

  it('with no element, uses this window', async () => {
    const main = vi.fn(() => Promise.resolve())
    mainClipboard(main)
    await expect(copyText('SPY')).resolves.toBe(true)
    expect(main).toHaveBeenCalledWith('SPY')
  })
})
