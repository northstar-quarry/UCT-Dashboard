// ROUND-3 #7 (lane CH): the phone ƒx sheet's indicator templates, PARITY with the desktop's Chart Settings →
// Indicators → "Indicator templates": same flag, same store, same sentences. A template saved on the phone is applied
// by the desktop bar from the same stored list.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

const H = vi.hoisted(() => ({ stored: undefined, writes: [], answer: undefined }))
vi.mock('../../../hooks/usePreferences', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    default: () => ({
      prefs: { indicator_templates: H.stored === undefined ? undefined : JSON.stringify(H.stored) },
      setPref: vi.fn(),
      setPrefMerged: vi.fn(async (key, updater) => {
        const next = updater(H.stored)
        if (next === undefined) return undefined
        H.writes.push({ key, next })
        const answer = H.answer || { ok: true }
        if (answer.ok) H.stored = next
        return answer
      }),
    }),
  }
})

const { default: MobileIndicatorTemplates } = await import('./MobileIndicatorTemplates')
const { default: IndicatorTemplatesBar } = await import('../../../components/chart/IndicatorTemplatesBar')
const registry = await import('../../../components/chart/engine/nativeRegistry')
const { mergeChartSettings } = await import('../../../components/chart/chartDefaults')
const { withInstances } = await import('../../../components/chart/engine/instanceControls')

function chart() {
  const base = mergeChartSettings(null)
  const cs = mergeChartSettings(JSON.stringify({
    ...base,
    indicatorInstances: [{ instanceId: 'inst:rsi:1', defId: 'rsi', inputs: { period: 7 }, hidden: false }],
  }))
  return withInstances(cs, cs.indicatorInstances, registry)
}
const empty = () => mergeChartSettings(JSON.stringify({ ...mergeChartSettings(null), indicatorInstances: [], overlays: [] }))

beforeEach(() => { H.stored = undefined; H.writes = []; H.answer = undefined })
afterEach(() => { cleanup(); vi.unstubAllEnvs() })

describe('phone indicator templates', () => {
  it('⛔ flag OFF: renders nothing (the desktop rule)', () => {
    const { container } = render(<MobileIndicatorTemplates cs={chart()} onWrite={vi.fn()} registry={registry} />)
    expect(container.innerHTML).toBe('')
  })

  it('saves this chart’s indicators under a name, through setPrefMerged(indicator_templates)', async () => {
    vi.stubEnv('VITE_INDICATOR_TEMPLATES_ENABLED', '1')
    render(<MobileIndicatorTemplates cs={chart()} onWrite={vi.fn()} registry={registry} />)
    fireEvent.click(screen.getByRole('button', { name: /Indicator templates/ }))
    expect(screen.getByText(/No indicator templates yet/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Save this chart’s indicators/ }))
    fireEvent.change(screen.getByLabelText('Indicator template name'), { target: { value: 'My RSI' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save template' })) })
    expect(H.writes).toHaveLength(1)
    expect(H.writes[0].key).toBe('indicator_templates')
    expect(H.writes[0].next[0]).toMatchObject({ name: 'My RSI' })
    expect(screen.getByRole('status').textContent).toMatch(/Saved “My RSI”/)
  })

  it('a refused write says so (never "Saved")', async () => {
    vi.stubEnv('VITE_INDICATOR_TEMPLATES_ENABLED', '1')
    H.answer = { ok: false }
    render(<MobileIndicatorTemplates cs={chart()} onWrite={vi.fn()} registry={registry} />)
    fireEvent.click(screen.getByRole('button', { name: /Indicator templates/ }))
    fireEvent.click(screen.getByRole('button', { name: /Save this chart’s indicators/ }))
    fireEvent.change(screen.getByLabelText('Indicator template name'), { target: { value: 'X' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save template' })) })
    expect(screen.getByRole('status').textContent).toMatch(/Couldn’t save “X”/)
  })

  it('PARITY: a template saved on the phone is applied by the desktop bar, and one applied on the phone writes the chart', async () => {
    vi.stubEnv('VITE_INDICATOR_TEMPLATES_ENABLED', '1')
    render(<MobileIndicatorTemplates cs={chart()} onWrite={vi.fn()} registry={registry} />)
    fireEvent.click(screen.getByRole('button', { name: /Indicator templates/ }))
    fireEvent.click(screen.getByRole('button', { name: /Save this chart’s indicators/ }))
    fireEvent.change(screen.getByLabelText('Indicator template name'), { target: { value: 'Swing' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save template' })) })
    cleanup()
    // the desktop applies the phone's template
    const onChange = vi.fn()
    render(<IndicatorTemplatesBar settings={empty()} onChange={onChange} registry={registry} />)
    fireEvent.click(screen.getByRole('button', { name: /Indicator templates \(1\)/ }))
    fireEvent.click(screen.getByTitle('Add the indicators in “Swing” to this chart'))
    expect(onChange.mock.calls[0][0].indicatorInstances.some((i) => i.defId === 'rsi' && i.inputs.period === 7)).toBe(true)
    cleanup()
    // the phone applies it too, through the sheet's own write
    const onWrite = vi.fn()
    render(<MobileIndicatorTemplates cs={empty()} onWrite={onWrite} registry={registry} />)
    // collapsed, the row reads nothing (the sheet's first open is unchanged); opened, it counts the list
    fireEvent.click(screen.getByRole('button', { name: 'Indicator templates' }))
    expect(screen.getByRole('button', { name: /Indicator templates \(1\)/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add the indicators in Swing to this chart' }))
    expect(onWrite).toHaveBeenCalledTimes(1)
    const next = onWrite.mock.calls[0][0]
    expect(next.indicatorInstances.some((i) => i.defId === 'rsi' && i.inputs.period === 7)).toBe(true)
    expect(screen.getByRole('status').textContent).toMatch(/from “Swing”/)
  })

  it('delete asks first, then removes the template from the store', async () => {
    vi.stubEnv('VITE_INDICATOR_TEMPLATES_ENABLED', '1')
    const { captureIndicatorTemplate } = await import('../../../components/chart/builder/indicatorTemplates')
    H.stored = [captureIndicatorTemplate(chart(), registry, { name: 'Swing' }).template]
    render(<MobileIndicatorTemplates cs={chart()} onWrite={vi.fn()} registry={registry} />)
    fireEvent.click(screen.getByRole('button', { name: 'Indicator templates' }))
    fireEvent.click(screen.getByLabelText('Delete indicator template Swing'))
    expect(H.writes).toHaveLength(0)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete “Swing”' })) })
    expect(H.stored).toEqual([])
    expect(screen.getByRole('status').textContent).toMatch(/Deleted “Swing”/)
  })
})

describe('the ƒx sheet mounts the templates row', () => {
  it('flag ON: the row sits in the sheet’s More section; flag OFF: it is absent', async () => {
    const { default: MobileIndicatorSheet } = await import('./MobileIndicatorSheet')
    const props = { open: true, onClose: vi.fn(), cs: chart(), onWrite: vi.fn(), onBrowseLibrary: vi.fn(), onOpenSettings: vi.fn() }
    render(<MobileIndicatorSheet {...props} />)
    expect(screen.queryByTestId('mobile-indicator-templates')).toBeNull()
    cleanup()
    vi.stubEnv('VITE_INDICATOR_TEMPLATES_ENABLED', '1')
    render(<MobileIndicatorSheet {...props} />)
    expect(screen.getByTestId('mobile-indicator-templates')).toBeTruthy()
  })
})
