// /support?report=problem (or idea, question): the link Discord's /report hands a member (Release 6 spec B4). The
// Support page opens the report panel of that kind, once, and the parameter leaves the address.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import { OPEN_REPORT_EVENT, markFeedbackMenuMounted } from '../components/feedbackDoor'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import Support from './Support'

let asked
let dropHost
const onAsk = (e) => asked.push(e.detail)

beforeEach(() => {
  __resetNotebookFlags()
  asked = []
  window.addEventListener(OPEN_REPORT_EVENT, onAsk)
  dropHost = markFeedbackMenuMounted()                     // the app shell's host is there, as on every Layout page
  globalThis.fetch = vi.fn(async (url) => {
    if (url === '/api/auth/preferences') return { ok: true, json: async () => ({}) }
    if (url === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (url === '/api/auth/tickets') return { ok: true, json: async () => [] }
    if (url === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: false, json: async () => ({}) }
  })
})
afterEach(() => {
  cleanup()
  window.removeEventListener(OPEN_REPORT_EVENT, onAsk)
  dropHost?.()
  dropHost = null
  __resetNotebookFlags()
  vi.restoreAllMocks()
})

function Where() {
  const l = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <p data-testid="where">{l.pathname + l.search}</p>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate('/support?report=idea')}>The link again</button>
    </>
  )
}
function renderAt(entries, { isPaid = true, index } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: isPaid ? 'pro' : null, isPaid }}>
        <MemoryRouter initialEntries={entries} initialIndex={index ?? entries.length - 1}>
          <Where />
          <Routes>
            <Route path="/support" element={<Support />} />
            <Route path="/charts" element={<p>The charts page</p>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}
const where = () => screen.getByTestId('where').textContent
/** The page is the list, as on a plain /support (its "Write to support" is there: in the header and on the contact card). */
const listShown = async () => { expect((await screen.findAllByRole('button', { name: 'Write to support' })).length).toBeGreaterThan(0) }
/** The door fires on the next frame: give it that frame, and one more for anything that would fire twice. */
const frames = async (n = 3) => {
  for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => requestAnimationFrame(() => r())) })
}

describe('/support?report=<kind>', () => {
  it.each(['problem', 'idea', 'question'])('?report=%s opens the report panel as that kind, once, and the parameter is gone', async (kind) => {
    renderAt(['/support?report=' + kind])
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0].kind).toBe(kind)
    expect(asked[0].prefill).toBe('')                       // nothing is written for the member
    await waitFor(() => expect(where()).toBe('/support'))
    await frames()
    expect(asked).toHaveLength(1)
    // the page itself is the list, as on a plain /support
    await listShown()
  })

  it('the rest of the address stays as it was', async () => {
    renderAt(['/support?from=discord&report=question&x=1'])
    await waitFor(() => expect(asked).toHaveLength(1))
    await waitFor(() => expect(where()).toBe('/support?from=discord&x=1'))
  })

  it.each(['bug', '', 'PROBLEM', 'problem,idea', 'menu'])('an unknown kind (?report=%s) does nothing and is left alone', async (value) => {
    const at = '/support?report=' + value
    renderAt([at])
    await listShown()
    await frames()
    expect(asked).toEqual([])
    expect(where()).toBe(at)
  })

  it('CONTROL: a plain /support opens nothing', async () => {
    renderAt(['/support'])
    await listShown()
    await frames()
    expect(asked).toEqual([])
    expect(where()).toBe('/support')
  })

  it('the parameter is removed by a replace: Back leaves the page instead of opening the panel again', async () => {
    renderAt(['/charts', '/support?report=problem'])
    await waitFor(() => expect(asked).toHaveLength(1))
    await waitFor(() => expect(where()).toBe('/support'))
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(where()).toBe('/charts'))
    await frames()
    expect(asked).toHaveLength(1)
  })

  it('the link pressed a second time while the page is open opens the panel again, once', async () => {
    renderAt(['/support?report=idea'])
    await waitFor(() => expect(asked).toHaveLength(1))
    await waitFor(() => expect(where()).toBe('/support'))
    fireEvent.click(screen.getByRole('button', { name: 'The link again' }))
    await waitFor(() => expect(asked).toHaveLength(2))
    expect(asked[1].kind).toBe('idea')
    await waitFor(() => expect(where()).toBe('/support'))
    await frames()
    expect(asked).toHaveLength(2)
  })

  it('a member without a plan gets the panel too', async () => {
    renderAt(['/support?report=problem'], { isPaid: false })
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0].kind).toBe('problem')
  })

  it('opening the panel sends nothing: every request the page made is a read', async () => {
    renderAt(['/support?report=problem'])
    await waitFor(() => expect(asked).toHaveLength(1))
    await frames()
    const writes = globalThis.fetch.mock.calls.filter(([, init = {}]) => init.method && init.method !== 'GET')
    expect(writes).toEqual([])
  })

  it('outside the app shell (no panel to open) the form is the way in, and the parameter still goes', async () => {
    dropHost()
    dropHost = null
    renderAt(['/support?report=problem'])
    await waitFor(() => expect(where()).toBe('/support?view=new'))
    await frames()
    expect(asked).toEqual([])
  })
})
