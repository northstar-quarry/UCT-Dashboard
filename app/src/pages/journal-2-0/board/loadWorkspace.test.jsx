// The boards' code is asked for as the Journal's route is drawn, with what the address will need next, and only then.
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const asked = []

const at = async (path, on) => {
  asked.length = 0
  vi.resetModules()
  vi.doMock('./JournalWorkspace', () => { asked.push('workspace'); return { default: () => null } })
  vi.doMock('./JournalBoard', () => { asked.push('grid'); return { default: () => null } })
  window.history.replaceState(null, '', path)
  const { useWorkspaceAhead } = await import('./loadWorkspace')
  function Route() { useWorkspaceAhead(on); return null }
  render(<Route />)
}
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/') })

describe('the boards asked for ahead', () => {
  it('a board needs the page and its grid', async () => {
    await at('/journal/trades', true)
    await waitFor(() => expect([...asked].sort()).toEqual(['grid', 'workspace']))
  })
  it('the Notebook alone on its board needs no grid', async () => {
    await at('/journal/notebook', true)
    await waitFor(() => expect(asked).toEqual(['workspace']))
    await new Promise(r => setTimeout(r, 50))
    expect(asked).toEqual(['workspace'])
  })
  it('CONTROL: with the boards off neither is', async () => {
    await at('/journal/trades', false)
    await new Promise(r => setTimeout(r, 50))
    expect(asked).toEqual([])
  })
})
