// App defect D19 (2026-12-19): the page's segment titles are headings (VoiceOver rotor). Mocks as setupFeedback.test.jsx.
import { expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'

const RUNDOWN = '<section class="rd-seg" data-seg="tape"><div class="rd-seg-label">THE TAPE</div><p>x</p></section>'
  + '<section class="rd-seg" data-seg="macro"><div class="rd-seg-label">MACRO</div><p>y</p></section>'
vi.mock('swr', () => ({
  default: vi.fn((key) => (key === '/api/rundown' ? { data: { html: RUNDOWN, date: '2026-10-02' } } : { data: null })),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}))
vi.mock('../context/AuthContext', async (orig) => ({
  ...(await orig()),
  useAuth: () => ({ user: { id: 'u1', role: 'member' }, isPaid: true, plan: 'pro' }),
}))

it('each rundown segment title is a level-2 heading', async () => {
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ feedback: {} }) }))
  const { renderWithProviders } = await import('../test-utils')
  const { default: MorningWire } = await import('./MorningWire')
  const { container } = renderWithProviders(<MorningWire />)
  await waitFor(() => expect(container.querySelectorAll('.rd-seg-label[role="heading"][aria-level="2"]')).toHaveLength(2))
})
