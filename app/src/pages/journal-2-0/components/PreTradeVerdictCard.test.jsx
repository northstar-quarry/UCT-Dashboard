import { afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VoiceContext } from '../../../context/VoiceContext'
import PreTradeVerdictCard from './PreTradeVerdictCard'

const show = (verdict, props = {}) => render(<PreTradeVerdictCard verdict={verdict} isLoading={false} {...props} />)
const block = () => screen.getByRole('region', { name: 'What Compass says' })

describe('PreTradeVerdictCard', () => {
  it('renders nothing when verdict is null', () => {
    const { container } = show(null)
    expect(container.firstChild).toBeNull()
  })

  it('says that Compass is thinking when isLoading', () => {
    show(null, { isLoading: true })
    expect(screen.getByRole('status')).toHaveTextContent('Compass is thinking…')
  })

  it('what went wrong is said in the words it was given, without a code or an "error" before it', () => {
    show(null, { error: 'Compass could not check this trade. Try again.' })
    expect(screen.getByRole('alert').textContent).toBe('Compass could not check this trade. Try again.')
  })

  it.each([['GO', 'Go'], ['HOLD', 'Hold'], ['SKIP', 'Skip']])('%s is the word "%s", in one block with its reason', (label, word) => {
    show({ label, paragraph: 'Bull Flag at **AMBER** is +1.8R over last 90d.', factors: ['90d setup avg: +1.8R'] })
    expect(screen.getByRole('heading').textContent).toBe(`Compass: ${word}`)
    expect(screen.getByText(word)).toHaveAttribute('data-verdict', label)
    expect(block()).toHaveTextContent('Bull Flag at AMBER is +1.8R over last 90d.')
    expect(block().textContent).not.toMatch(/\*|GO|HOLD|SKIP/)
  })

  it('no size of the account yet is no verdict: it has no word, only the reason', () => {
    show({ label: 'ERROR', paragraph: 'Set your account size first.', factors: ['account_size missing'] })
    expect(screen.getByRole('heading').textContent).toBe('Compass cannot judge this trade yet')
    expect(block()).toHaveTextContent('Set your account size first.')
    expect(block().textContent).not.toMatch(/error|account_size/i)
  })

  it('what it weighed is behind its own line', () => {
    show({ label: 'GO', source: 'llm', paragraph: 'Looks fine.', factors: ['Setup **+1.8R** avg', 'Backdrop AMBER fit', 'LLM response was not JSON'] })
    const more = screen.getByText('What Compass weighed').closest('details')
    expect(more.open).toBe(false)
    expect([...more.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Setup +1.8R avg', 'Backdrop AMBER fit'])      // not what it says about itself
    fireEvent.click(screen.getByText('What Compass weighed'))
    expect(more.open).toBe(true)
  })

  it('an amount in what it weighed carries privacy mode\'s mark, as those in its answer do', () => {
    show({ label: 'HOLD', source: 'llm', paragraph: 'You are down $250 today.', factors: ['down $250 today', 'Backdrop AMBER fit'] })
    const [first, second] = screen.getByText('What Compass weighed').closest('details').querySelectorAll('li')
    expect(first.textContent).toBe('down $250 today')
    expect(first.querySelector('[data-private]').textContent).toBe('$250')
    expect(second.querySelector('[data-private]')).toBeNull()
    expect(block().querySelectorAll('[data-private]')).toHaveLength(2)
  })

  it('a limit is one fact: nothing is listed under it', () => {
    show({ label: 'SKIP', source: 'hard_check', paragraph: 'Risk exceeds your 1% cap.', factors: ['risk 2.0% > cap 1%'] })
    expect(block()).toHaveTextContent('Risk exceeds your 1% cap.')
    expect(screen.queryByText('What Compass weighed')).toBeNull()
    expect(block().textContent).not.toContain('risk 2.0% > cap')
  })

  it('says once, in one line, that it is not advice', () => {
    show({ label: 'GO', paragraph: 'Looks fine.', factors: [] })
    expect(screen.getAllByText('For learning, not investment advice. Every trade is your own decision.')).toHaveLength(1)
  })
})

describe('PreTradeVerdictCard read aloud', () => {
  afterEach(() => { vi.restoreAllMocks() })
  it.each([['SKIP', 'Hold up. Compass says skip. Too big.', 1.1], ['HOLD', 'Heads up. Compass says hold. Too big.', undefined], ['GO', 'Compass says go. Too big.', undefined], ['ERROR', 'Too big.', undefined]])('%s: "%s"', async (label, text, speed) => {
    const sent = []
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (url === '/api/voice/settings') return { ok: true, json: async () => ({ enabled: true, proactive_speak: true }) }
      sent.push(JSON.parse(opts.body))
      return { ok: false }
    })
    render(<VoiceContext.Provider value={{ status: 'idle', mode: null, getPlayGen: () => 1, playWhenCurrent: vi.fn() }}><PreTradeVerdictCard verdict={{ label, paragraph: 'Too big.', factors: [] }} /></VoiceContext.Provider>)
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual(speed ? { text, speed } : { text })
  })

  it('reads the words, not their marks or codes', async () => {
    const sent = []
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (url === '/api/voice/settings') return { ok: true, json: async () => ({ enabled: true, proactive_speak: true }) }
      sent.push(JSON.parse(opts.body))
      return { ok: false }
    })
    render(<VoiceContext.Provider value={{ status: 'idle', mode: null, getPlayGen: () => 1, playWhenCurrent: vi.fn() }}><PreTradeVerdictCard verdict={{ label: 'GO', paragraph: 'Your **last three** ended in an `early_exit`.', factors: [] }} /></VoiceContext.Provider>)
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].text).toBe('Compass says go. Your last three ended in an early exit.')
  })
})
