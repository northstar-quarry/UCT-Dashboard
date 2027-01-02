// Who has the keyboard (keyboardKept.js). A browser takes it from a button that is switched off, with the next drawing; jsdom leaves it
// there, so `off` takes it away itself.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import keepKeyboard from './keyboardKept'

function Page({ children }) { useEffect(() => keepKeyboard(), []); return children }
const draw = (what) => render(<Page>{what}</Page>)
const button = (name) => screen.getByRole('button', { name })
const noticed = () => act(async () => { await Promise.resolve() })
const off = async (el) => { el.blur(); el.disabled = true; await noticed() }
const on = async (el) => { el.disabled = false; await noticed() }
/** A window that comes up by itself, as the question about AI does. */
const question = () => {
  const win = document.body.appendChild(document.createElement('div'))
  win.setAttribute('role', 'dialog'); win.tabIndex = -1; win.innerHTML = '<button>Not now</button>'
  return win
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a button that is switched off while it works', () => {
  it('gets the keyboard back when it is on again', async () => {
    draw(<><button>Write it</button><button>Other</button></>)
    button('Write it').focus()
    await off(button('Write it'))
    expect(document.body).toHaveFocus()
    await on(button('Write it'))
    expect(button('Write it')).toHaveFocus()
  })
  it('does not when the member has gone on meanwhile, by a key or by a press', async () => {
    draw(<><button>Write it</button><button>Other</button></>)
    const it = button('Write it')
    it.focus(); await off(it)
    button('Other').focus()
    await on(it)
    expect(button('Other')).toHaveFocus()
    it.focus(); await off(it)
    fireEvent.pointerDown(document.body)
    await on(it)
    expect(document.body).toHaveFocus()
  })
  it('a question that comes up in between is not going on: closed, the button gets it back', async () => {
    draw(<button>Write it</button>)
    const it = button('Write it')
    it.focus(); await off(it)
    const win = question()
    button('Not now').focus()
    fireEvent.pointerDown(button('Not now'))
    win.remove()
    await on(it)
    expect(it).toHaveFocus()
  })
  it('a field does not bring up the keyboard of a phone again', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: q === '(pointer: coarse)' }))
    draw(<><input aria-label="Question" /><button>Ask</button></>)
    const field = screen.getByLabelText('Question')
    field.focus(); await off(field); await on(field)
    expect(document.body).toHaveFocus()
    button('Ask').focus(); await off(button('Ask')); await on(button('Ask'))
    expect(button('Ask')).toHaveFocus()
  })
  it('what had the keyboard before this was loaded gets it back too', async () => {
    const it = document.body.appendChild(document.createElement('button'))
    it.focus()
    const stop = keepKeyboard()
    await off(it); await on(it)
    expect(it).toHaveFocus()
    stop(); it.remove()
  })
  it('one that is gone when the work is done gets nothing', async () => {
    draw(<p><button>Save</button></p>)      // in a line of its own: what React put into the page itself, only React may take out
    const it = button('Save')
    it.focus(); await off(it)
    it.remove()
    await noticed()
    expect(document.body).toHaveFocus()
  })
})

describe('in a window', () => {
  const inWindow = (onKeyDown, rest = null) => draw(<><button>Beside</button><div role="dialog" aria-label="Customize" tabIndex={-1} onKeyDown={onKeyDown}><p><button>Delete</button></p>{rest}</div></>)
  const win = () => screen.getByRole('dialog', { name: 'Customize' })

  it('what had the keyboard is gone for good: the window has it, and Escape still closes it', async () => {
    const closed = vi.fn()
    inWindow((e) => { if (e.key === 'Escape') closed() })
    button('Delete').focus()
    button('Delete').remove()
    expect(document.body).toHaveFocus()
    await noticed()
    expect(win()).toHaveFocus()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(closed).toHaveBeenCalledTimes(1)
  })
  it('a button that stays switched off leaves it to the window; one that comes on again gets it back from there', async () => {
    inWindow()
    const it = button('Delete')
    it.focus()
    it.disabled = true                          // still `activeElement` for a moment, in a browser too
    await noticed()
    expect(win()).toHaveFocus()
    await on(it)
    expect(it).toHaveFocus()
  })
  it('the question closes and gives the keyboard to the window: the button gets it from there', async () => {
    inWindow()
    const it = button('Delete')
    it.focus(); it.disabled = true; await noticed()
    const asked = question()
    button('Not now').focus()
    asked.remove(); win().focus()                // as a sheet does when it closes
    await on(it)
    expect(it).toHaveFocus()
  })
  it('a press beside the window leaves the keyboard to the page, whatever changes in the window', async () => {
    inWindow()
    button('Delete').focus()
    fireEvent.pointerDown(document.body)
    button('Delete').blur()
    win().appendChild(document.createElement('p'))
    await noticed()
    expect(document.body).toHaveFocus()
  })
  it('leaves alone what still has the keyboard', async () => {
    inWindow(undefined, <input aria-label="Name" />)
    screen.getByLabelText('Name').focus()
    win().appendChild(document.createElement('p'))
    button('Delete').disabled = true
    await noticed()
    expect(screen.getByLabelText('Name')).toHaveFocus()
  })
})
