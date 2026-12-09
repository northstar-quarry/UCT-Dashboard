import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import useTabHotkey, { BoardPartContext } from './tabHotkey'

function Page({ fn }) {
  useTabHotkey('c', fn)
  return <p>page</p>
}
const press = () => fireEvent.keyDown(document, { key: 'c', code: 'KeyC' })

describe('a Journal page\'s single-letter shortcuts', () => {
  it('work on the page itself', () => {
    const fn = vi.fn()
    render(<Page fn={fn} />)
    press()
    expect(fn).toHaveBeenCalledTimes(1)
  })
  it('are off when the page is a widget on a board (two pages there would both answer one key)', () => {
    const a = vi.fn(); const b = vi.fn()
    render(<BoardPartContext.Provider value><Page fn={a} /><Page fn={b} /></BoardPartContext.Provider>)
    press()
    expect(a).not.toHaveBeenCalled()
    expect(b).not.toHaveBeenCalled()
  })
})
