// ⭐⭐ (2026-12-28) THE CREATE INDICATOR WINDOW'S "Write the code myself (JavaScript)": shown where the mount can open
// the dock on a program (the chart's), absent where it cannot (the Screener's mount passes no handler). Pressing it
// calls the handler and nothing else: no editor opens here, no request is sent.
// Mutant WCM-8 (ci/mutants/write-code-myself.json). Harness as BuilderSheet.evidence.test.jsx.
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { AuthContext } from '../../../context/AuthContext'
import BuilderSheet from './BuilderSheet'
import { START_CODE_LABEL } from './studio/starterScript'

const H = vi.hoisted(() => ({ requests: [] }))
function stubFetch() {
  H.requests = []
  global.fetch = vi.fn(async (url, init = {}) => {
    H.requests.push({ url: String(url), method: init.method || 'GET' })
    return { ok: true, status: 200, json: async () => ({ definitions: [] }) }
  })
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }) }
function mount(extra = {}) {
  return render(
    <AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
        <BuilderSheet open onClose={() => {}} onSaved={() => {}} settings={null} onChange={() => {}} {...extra} />
      </SWRConfig>
    </AuthContext.Provider>,
  )
}

beforeEach(() => { vi.useFakeTimers(); stubFetch() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the Create indicator window: Write the code myself', () => {
  it('with a handler, the link is on the start view, and pressing it calls the handler once and sends nothing', async () => {
    const onWriteCode = vi.fn()
    mount({ onWriteCode }); await flush()
    const link = screen.getByTestId('start-code')
    expect(link.textContent).toContain(START_CODE_LABEL)
    expect(screen.getByTestId('start-formula')).toBeTruthy()         // beside the formula's own start
    const before = H.requests.filter((r) => r.method !== 'GET').length
    await act(async () => { fireEvent.click(link) })
    expect(onWriteCode).toHaveBeenCalledTimes(1)
    expect(H.requests.filter((r) => r.method !== 'GET').length).toBe(before)
  })

  it('⛔ no handler, no link (a window that cannot open the dock never offers it)', async () => {
    mount(); await flush()
    expect(screen.getByTestId('start-formula')).toBeTruthy()         // CONTROL: the start view is the one on screen
    expect(screen.queryByTestId('start-code')).toBeNull()
  })
})
