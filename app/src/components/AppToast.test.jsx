// lib/appToast.js + AppToast: lib/ code with no screen says a sentence in the page, never a native alert() (2026-12-21).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import AppToast from './AppToast'
import { dismissAppToast, showAppToast, FAILED_TOAST } from '../lib/appToast'
import { OPEN_REPORT_EVENT, markFeedbackMenuMounted } from './feedbackDoor'
import { saveFileOrSay, NATIVE_MAX_BYTES, TOO_BIG, COULD_NOT_SAVE } from '../lib/saveFile'

afterEach(() => { act(() => dismissAppToast()); delete window.uctNative; vi.restoreAllMocks(); vi.useRealTimers() })

const inTheApp = (saveFile = vi.fn(async () => {})) => {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['saveFile'], saveFile }
}

describe('AppToast', () => {
  it('a message sent before the toast mounts is shown when it does, and Dismiss hides it', () => {
    showAppToast('Held for the toast.')
    render(<AppToast />)
    expect(screen.getByRole('status')).toHaveTextContent('Held for the toast.')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('goes away on its own, and a newer message is never cut short by the older one\'s timer', () => {
    vi.useFakeTimers()
    render(<AppToast />)
    act(() => { showAppToast('first') })
    act(() => { vi.advanceTimersByTime(4000) })
    act(() => { showAppToast('second') })
    act(() => { vi.advanceTimersByTime(4000) })
    expect(screen.getByRole('status')).toHaveTextContent('second')
    act(() => { vi.advanceTimersByTime(3000) })
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('AppToast: its frame', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/components/AppToast.module.css'), 'utf8')
  const rule = (name) => new RegExp(`\\.${name} \\{([^}]*)\\}`).exec(css)[1]
  it('good news has the quiet frame, never the gold of "here" and "chosen"; a failure keeps its own', () => {
    expect(rule('toast')).toMatch(/border: 1px solid var\(--border-accent\);/)
    expect(rule('error')).toMatch(/border-color: var\(--error/)
    render(<AppToast />)
    act(() => { showAppToast('Trade deleted.', 'info') })
    expect(screen.getByRole('status').className).not.toMatch(/error/)
    act(() => { showAppToast('The trade could not be deleted. Nothing was removed.') })
    expect(screen.getByRole('status').className).toMatch(/error/)
  })
})

describe('AppToast: Report this', () => {
  it('a toast that says something failed offers the link, with its sentence as the report\'s first words', async () => {
    const release = markFeedbackMenuMounted()
    render(<AppToast />)
    act(() => { showAppToast("The export didn't download. Try again.", 'error', FAILED_TOAST) })
    const opened = new Promise((resolve) => {
      window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
    })
    // Dismiss is still the toast's one button
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('link', { name: 'Report this' }))
    const detail = await opened
    release()
    expect(detail.kind).toBe('problem')
    expect(detail.prefill).toBe('I got this message: "The export didn\'t download. Try again." ')
    // its sentence is in the box now, so the toast is gone and cannot sit over the box
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('the caller decides it, never the tone: good news and a refusal sent with the default tone have no link', () => {
    render(<AppToast />)
    act(() => { showAppToast("Your widget shows Today's list.") })
    expect(screen.getByRole('status')).toHaveTextContent("Your widget shows Today's list.")
    expect(screen.queryByRole('link')).toBeNull()
    act(() => { showAppToast('That file is too large to save from the app.', 'error') })
    expect(screen.queryByRole('link')).toBeNull()
    act(() => { showAppToast('Saved.', 'info') })
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('saveFileOrSay', () => {
  it('a file too large for the app says the too-large sentence in the page, not in an alert', async () => {
    inTheApp()
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    render(<AppToast />)
    const big = { size: NATIVE_MAX_BYTES + 1, type: 'text/csv' }
    let out
    await act(async () => { out = await saveFileOrSay(big, 'big.csv') })
    expect(out).toBe('refused')
    expect(screen.getByRole('status')).toHaveTextContent(TOO_BIG)
    // the app's own limit, said in the sentence: nothing to report
    expect(screen.queryByRole('link')).toBeNull()
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('any other failure says one plain sentence, never the error text', async () => {
    inTheApp()
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    // the file could not be read for the share sheet: a fault with its own (internal) text
    const unreadable = { size: 1, type: 'text/plain', arrayBuffer: async () => { throw new Error('SecretInternalFault 0xdead') } }
    render(<AppToast />)
    await act(async () => { await saveFileOrSay(unreadable, 'x.txt') })
    expect(screen.getByRole('status')).toHaveTextContent(COULD_NOT_SAVE)
    expect(screen.getByRole('status')).not.toHaveTextContent('0xdead')
    // a save that failed can be reported from the toast
    expect(screen.getByRole('link', { name: 'Report this' })).toBeTruthy()
    expect(alertSpy).not.toHaveBeenCalled()
  })
})
