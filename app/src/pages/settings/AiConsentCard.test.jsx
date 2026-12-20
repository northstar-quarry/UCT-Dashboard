import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import AiConsentCard from './AiConsentCard'

const state = (granted) => ({ granted, current_version: 'v', providers: [{ name: 'Anthropic' }, { name: 'OpenAI' }, { name: 'Perplexity' }] })

afterEach(() => { vi.unstubAllGlobals(); delete window.__uctRawFetch })

describe('AiConsentCard', () => {
  it('shows the saved decision and the providers, and turning it off is recorded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(state(true)), { status: 200 })))
    const post = vi.fn(async () => new Response(JSON.stringify(state(false)), { status: 200 }))
    window.__uctRawFetch = post
    render(<AiConsentCard />)
    const row = await screen.findByTestId('ai-consent-row')
    expect(screen.getByText(/Anthropic, OpenAI, Perplexity/)).toBeTruthy()
    const box = row.querySelector('[role="checkbox"]')
    expect(box.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(box)
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/ai-consent', expect.objectContaining({ body: JSON.stringify({ granted: false }) })))
    await waitFor(() => expect(box.getAttribute('aria-checked')).toBe('false'))
  })

  it('renders nothing when the decision cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
    const { container } = render(<AiConsentCard />)
    await new Promise((r) => setTimeout(r, 20))
    expect(container.textContent).toBe('')
  })
})
