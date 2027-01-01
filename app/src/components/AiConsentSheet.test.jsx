import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AiConsentSheet from './AiConsentSheet'
import { requestConsent, currentRequest, settleConsent } from '../lib/aiConsent'

afterEach(() => { if (currentRequest()) act(() => settleConsent(false)); vi.restoreAllMocks() })

const PROVIDERS = [
  { name: 'Anthropic', what: 'Your questions and notes.' },
  { name: 'OpenAI', what: 'Voice.' },
  { name: 'Perplexity', what: 'Web research questions.' },
]

function mount() {
  return render(<MemoryRouter><AiConsentSheet /></MemoryRouter>)
}

describe('AiConsentSheet', () => {
  it('renders nothing until a request needs consent', () => {
    mount()
    expect(screen.queryByTestId('ai-consent-sheet')).toBeNull()
  })

  it('lies over the window it was asked from, which is then the one that waits', async () => {
    const { container } = render(<div style={{ position: 'fixed', zIndex: 8800 }}>A form of the Journal (formParts.jsx)</div>)
    mount()
    act(() => { requestConsent({ providers: PROVIDERS }) })
    let layer = await screen.findByTestId('ai-consent-sheet')
    while (layer.parentElement !== document.body) layer = layer.parentElement
    expect(Number(layer.style.zIndex)).toBeGreaterThan(Number(container.firstChild.style.zIndex))
  })

  it('names every provider and what is sent to it', async () => {
    mount()
    act(() => { requestConsent({ providers: PROVIDERS }) })
    const sheet = await screen.findByTestId('ai-consent-sheet')
    for (const p of PROVIDERS) {
      expect(sheet.textContent).toContain(p.name)
      expect(sheet.textContent).toContain(p.what)
    }
    expect(sheet.textContent).toMatch(/Nothing is sent until you allow it/)
  })

  it('Allow records the yes on the server, then resolves true', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ granted: true }), { status: 200 }))
    window.__uctRawFetch = fetchSpy
    mount()
    let decided
    act(() => { requestConsent({ providers: PROVIDERS }).then((v) => { decided = v }) })
    fireEvent.click(await screen.findByTestId('ai-consent-allow'))
    await waitFor(() => expect(decided).toBe(true))
    expect(fetchSpy).toHaveBeenCalledWith('/api/ai-consent', expect.objectContaining({ method: 'POST', body: JSON.stringify({ granted: true }) }))
    delete window.__uctRawFetch
  })

  it('a failed save keeps the sheet open and says so', async () => {
    window.__uctRawFetch = vi.fn(async () => new Response('', { status: 503 }))
    mount()
    let decided
    act(() => { requestConsent({ providers: PROVIDERS }).then((v) => { decided = v }) })
    fireEvent.click(await screen.findByTestId('ai-consent-allow'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(decided).toBeUndefined()
    delete window.__uctRawFetch
  })

  it('Not now records nothing and resolves false', async () => {
    const fetchSpy = vi.fn()
    window.__uctRawFetch = fetchSpy
    mount()
    let decided
    act(() => { requestConsent({ providers: PROVIDERS }).then((v) => { decided = v }) })
    fireEvent.click(await screen.findByTestId('ai-consent-decline'))
    await waitFor(() => expect(decided).toBe(false))
    expect(fetchSpy).not.toHaveBeenCalled()
    delete window.__uctRawFetch
  })
})
