import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AiConsentHost from './AiConsentHost'
import { requestConsent, currentRequest, settleConsent } from '../lib/aiConsent'

afterEach(() => { if (currentRequest()) act(() => settleConsent(false)) })

describe('AiConsentHost', () => {
  it('renders nothing (and loads no sheet) until a request needs consent, then shows the sheet', async () => {
    render(<MemoryRouter><AiConsentHost /></MemoryRouter>)
    expect(screen.queryByTestId('ai-consent-sheet')).toBeNull()
    act(() => { requestConsent({ providers: [{ name: 'Anthropic', what: 'x' }] }) })
    expect(await screen.findByTestId('ai-consent-sheet')).toBeTruthy()
    act(() => settleConsent(false))
    expect(screen.queryByTestId('ai-consent-sheet')).toBeNull()
  })
})
