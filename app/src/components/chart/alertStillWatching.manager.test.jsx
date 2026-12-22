// The list of every alert says the same sentence as the chart's alert form for an alert whose indicator was taken off
// the chart, as plain text (`alertStillWatching.js`). Apart from `alertStillWatching.test.jsx`, which stands the
// chart form's hook in: this list is fetched for real.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

import IndicatorAlertManager from './IndicatorAlertManager'
import managerStyles from './IndicatorAlertManager.module.css'
import { AuthContext } from '../../context/AuthContext'
import { stillWatchingWords } from './alertStillWatching'

const row = (over = {}) => ({ id: 1, sym: 'AAPL', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', active: true,
  trigger_count: 0, created_at: 1_700_000_000, instance_label: 'RSI(7)', instance_missing: false, last_value: null, triggered_at: null,
  state: 'armed', state_detail: null, scope: null, ...over })

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete globalThis.fetch })

describe('the list of every alert', () => {
  function mount(served) {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ alerts: served }) }))
    return render(
      <AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
          <IndicatorAlertManager />
        </SWRConfig>
      </AuthContext.Provider>,
    )
  }

  it('says the same sentence, in the same plain style', async () => {
    mount([row({ instance_missing: true })])
    const line = await waitFor(() => screen.getByTestId('alert-still-watching'))
    expect(line.textContent).toBe(stillWatchingWords())
    expect(line.className).toBe(managerStyles.stillWatching)
    expect(line.className).not.toContain(managerStyles.cannotFire)
  })

  it('CONTROL a row whose indicator is on the chart has no such line', async () => {
    mount([row()])
    await waitFor(() => expect(document.querySelector('[data-alert-id]')).not.toBeNull())
    expect(screen.queryByTestId('alert-still-watching')).toBeNull()
  })
})
