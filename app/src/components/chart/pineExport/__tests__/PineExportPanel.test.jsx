// app/src/components/chart/pineExport/__tests__/PineExportPanel.test.jsx
//
// G13 panel: closed until opened; opened, it shows the checked script with a copy button and says "checked against
// UCT's Pine engine" (never TradingView), or the refusal sentence, with a partial export offered where parts translate.
// The check is handed in (it is `checkPineExport` in the product).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import PineExport from '../PineExportPanel'
import { LazyPineExport } from '../pineExportDoor'

const DEF = { id: 'u_t', compute: { kind: 'ast', ast: { type: 'series', name: 'close' } }, plots: [{ key: 'v' }], meta: { name: 'T' } }
const OK = {
  ok: true, script: '//@version=6\nindicator("T", overlay = false)\nplot(close, "v")\n', dropped: [], fixed: [], notes: [],
  compared: { outputs: 1, bars: 5000 }, maxDiff: 0,
}

function openPanel(container) {
  const details = container.querySelector('[data-pine-export]')
  details.open = true
  fireEvent(details, new Event('toggle'))
  return details
}

describe('G13 Export to Pine panel', () => {
  it('is closed until opened, and checks nothing before', async () => {
    const check = vi.fn(() => OK)
    const { container } = render(<PineExport def={DEF} check={check} />)
    expect(screen.getByText('Export to Pine')).toBeTruthy()
    // the check runs a frame after the panel opens: wait past it
    await new Promise((r) => { setTimeout(r, 30) })
    expect(check).not.toHaveBeenCalled()
    expect(container.querySelector('[data-pine-export-script]')).toBeNull()
  })

  it('opened: the checked script, a copy button, and the check said as UCT\'s Pine engine, not TradingView', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const check = vi.fn(() => OK)
    const { container } = render(<PineExport def={DEF} check={check} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-pine-export-script]')).toBeTruthy())
    expect(check).toHaveBeenCalledWith(DEF, { partial: false })
    expect(container.querySelector('[data-pine-export-script]').textContent).toBe(OK.script)
    const said = container.querySelector('[data-pine-export-checked]').textContent
    expect(said).toContain('Checked against UCT\'s Pine engine')
    expect(said).toContain('5000 bars')
    expect(said).toContain('Not compared with TradingView')
    expect(container.textContent).not.toMatch(/matches TradingView/i)
    expect(container.textContent).not.toContain('—')
    fireEvent.click(container.querySelector('[data-pine-export-copy]'))
    expect(writeText).toHaveBeenCalledWith(OK.script)
    await waitFor(() => expect(screen.getByText('Copied')).toBeTruthy())
  })

  it('a refusal shows the sentence, offers the parts that translate, and a partial export lists what it left out', async () => {
    const refused = { ok: false, reason: 'This indicator cannot be exported to Pine exactly. the drawings: x.', refusals: [{ part: 'the drawings', node: 'x', why: 'y' }] }
    const partial = { ...OK, dropped: [{ part: 'the drawings', why: 'y' }] }
    const check = vi.fn((d, o) => (o.partial ? partial : refused))
    const { container } = render(<PineExport def={DEF} check={check} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-pine-export-refused]')).toBeTruthy())
    expect(container.textContent).toContain('cannot be exported to Pine exactly')
    expect(container.querySelector('[data-pine-export-script]')).toBeNull()
    fireEvent.click(container.querySelector('[data-pine-export-partial]'))
    await waitFor(() => expect(container.querySelector('[data-pine-export-dropped]')).toBeTruthy())
    expect(check).toHaveBeenLastCalledWith(DEF, { partial: true })
    expect(container.querySelector('[data-pine-export-dropped]').textContent).toContain('the drawings')
  })

  it('a whole-indicator refusal offers no partial export', async () => {
    const check = vi.fn(() => ({ ok: false, reason: 'This indicator cannot be exported to Pine: imported.', refusals: [{ part: 'indicator', node: 'the indicator', why: 'z' }] }))
    const { container } = render(<PineExport def={DEF} check={check} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-pine-export-refused]')).toBeTruthy())
    expect(container.querySelector('[data-pine-export-partial]')).toBeNull()
  })

  it('the lazy door renders nothing for a definition that is not a formula', () => {
    const { container } = render(<LazyPineExport def={{ compute: { kind: 'native', fn: 'x' } }} />)
    expect(container.innerHTML).toBe('')
  })
})
