// Chart Settings → Create from picture, through the real window and the real template writers: only the network answer is
// a stand-in (the shape `api/services/chart_from_picture.py` sends).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ChartFromPicture from './ChartFromPicture'
import { freeName } from './pictureTemplate'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import { ZETA } from './__tests__/zetaPicture.fixture'

const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const shot = () => new File(['x'], 'chart.png', { type: 'image/png' })
const choose = (file = shot()) => fireEvent.change(document.querySelector('input[type=file]'), { target: { files: [file] } })

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:chart')
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async () => answer(ZETA)))
})
afterEach(() => vi.unstubAllGlobals())

describe('Create from picture', () => {
  it('sends the picture once and lists what was matched, with nothing changed until a button is pressed', async () => {
    const onSave = vi.fn(), onUse = vi.fn(), onClose = vi.fn()
    render(<ChartFromPicture onSave={onSave} onUse={onUse} onClose={onClose} />)
    choose()
    await screen.findByText('SMA 200')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe('/api/chart-picture/read')
    for (const t of ['EMA 9', 'EMA 20', 'SMA 5', 'SMA 50', 'Inside candles', 'Watermark: ticker, company, sector, industry', 'Timeframe 1D']) expect(screen.getByText(t)).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled(); expect(onUse).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave.mock.calls[0][0].name).toBe('TC2000 1D')
    expect(onUse).not.toHaveBeenCalled(); expect(onClose).toHaveBeenCalled()
  })

  it('a refusal and a lost connection are sentences, and the picture can be read again', async () => {
    fetch.mockResolvedValueOnce(answer({ ok: false, reason: 'No price chart was found in that picture.' }))
    render(<ChartFromPicture onClose={() => {}} />)
    choose()
    expect((await screen.findByRole('alert')).textContent).toMatch(/No price chart was found/)
    fetch.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Read picture' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Check your connection/))
    fireEvent.click(screen.getByRole('button', { name: 'Read picture' }))
    await screen.findByText('SMA 200')
  })

  it.each([[429, { detail: 'Too many pictures this hour.' }, /Too many pictures/], [502, null, /couldn't be read just now/]])('a %i answer is a sentence', async (status, body, said) => {
    fetch.mockResolvedValueOnce(answer(body, status))
    render(<ChartFromPicture onClose={() => {}} />)
    choose()
    expect((await screen.findByRole('alert')).textContent).toMatch(said)
  })

  it('a file that is not a picture is never sent', () => {
    render(<ChartFromPicture onClose={() => {}} />)
    choose(new File(['x'], 'a.pdf', { type: 'application/pdf' }))
    expect(screen.getByRole('alert').textContent).toMatch(/PNG, JPG or WebP/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('never saves over a template that already has the name', () => {
    expect(freeName('TC2000 1D', ['Swing'])).toBe('TC2000 1D')
    expect(freeName('TC2000 1D', ['tc2000 1d', 'TC2000 1D 2'])).toBe('TC2000 1D 3')
  })
})

describe('an indicator UCT has no built-in for', () => {
  const script = '//@version=5\nindicator("Trend Line X", overlay=true)\nplot(ta.ema(close, 20), "Line", color=#26a69a)'
  const picture = JSON.parse(JSON.stringify(ZETA))
  picture.read.indicators = [{ ...picture.read.indicators[0], id: 'not_available', label: 'Trend Line X', numbers: [], colors: ['#26a69a'], pane: 'price', pane_number: 0 }]
  const serve = (store) => fetch.mockImplementation(async (url) => (url.endsWith('/read') ? answer(picture)
    : url.endsWith('/custom') ? answer({ ok: true, indicators: [{ number: 1, name: 'Trend Line X', script }] }) : store()))
  const saveButton = () => screen.getByRole('button', { name: 'Save' })

  it('joins the list as a best guess after the template is shown, and is saved and placed with the template', async () => {
    serve(() => answer({ def_id: 'u_00000000aaaa', version: 1, rev: 1 }))
    const onSave = vi.fn()
    render(<ChartFromPicture onSave={onSave} onClose={() => {}} />)
    choose()
    await screen.findByText('Timeframe 1D')
    await waitFor(() => expect(saveButton().disabled).toBe(false), { timeout: 20000 })
    expect(screen.getByText('Trend Line X').parentElement.textContent).toMatch(/Best guess/)
    expect(screen.queryByText('Not matched')).toBeNull()
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0].settings.indicatorInstances.filter((i) => !i.deleted).map((i) => i.defId)).toEqual(['u_00000000aaaa'])
  }, 30000)

  it('that cannot be saved says so, and the template is not saved without it', async () => {
    serve(() => answer({ detail: 'You have reached your limit of saved indicators.' }, 422))
    const onSave = vi.fn()
    render(<ChartFromPicture onSave={onSave} onClose={() => {}} />)
    choose()
    await screen.findByText('Timeframe 1D')
    await waitFor(() => expect(saveButton().disabled).toBe(false), { timeout: 20000 })
    fireEvent.click(saveButton())
    expect((await screen.findByRole('alert')).textContent).toMatch(/reached your limit/)
    expect(onSave).not.toHaveBeenCalled()
    // pressed again it is kept without the indicator, which is listed as not matched
    await waitFor(() => expect(screen.getByText('Not matched')).toBeTruthy())
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSave).toHaveBeenCalled())
  }, 30000)
})

describe('from Chart Settings', () => {
  it('Save and use: the chart gets the picture\'s settings and timeframe, and both windows close', async () => {
    const onChange = vi.fn(), onPickTimeframe = vi.fn(), onClose = vi.fn()
    render(<ChartSettingsModal open settings={mergeChartSettings('{}')} onChange={onChange} onClose={onClose} onPickTimeframe={onPickTimeframe} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create from picture' }))
    await waitFor(() => expect(document.querySelector('input[type=file]')).toBeTruthy(), { timeout: 5000 })
    choose()
    fireEvent.click(await screen.findByRole('button', { name: 'Save and use on this chart' }))
    const cs = onChange.mock.calls.at(-1)[0]
    expect([cs.candles.insideColor, cs.chartType, cs.watermark.lineSizes.ticker > 60]).toEqual(['#000000', 'hollow', true])
    expect(onPickTimeframe).toHaveBeenCalledWith('D')
    expect(onClose).toHaveBeenCalled()
  })

  it('Escape closes the picture window and leaves Chart Settings open, also after a button that went away', async () => {
    const onClose = vi.fn()
    let reads = 0   // (Chart Settings asks for things of its own: only the picture's answers are counted)
    fetch.mockImplementation(async (url) => answer(String(url).includes('chart-picture') && !reads++ ? { ok: false, reason: 'No price chart was found in that picture.' } : ZETA))
    render(<ChartSettingsModal open settings={mergeChartSettings('{}')} onChange={() => {}} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create from picture' }))
    await waitFor(() => expect(document.querySelector('input[type=file]')).toBeTruthy(), { timeout: 5000 })
    choose()
    const again = await screen.findByRole('button', { name: 'Read picture' })
    again.focus(); fireEvent.click(again)
    await screen.findByText('SMA 200')
    // Tab stays in this window: Chart Settings' own trap stands down while it is up
    // (with both traps up, every Tab is thrown back to the first control; left alone, the browser moves it on from here)
    const nameBox = screen.getByRole('textbox', { name: 'Template name' })
    nameBox.focus()
    fireEvent.keyDown(nameBox, { key: 'Tab' })
    expect(document.activeElement).toBe(nameBox)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(document.querySelector('input[type=file]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the inside day color can be switched off again by hand', () => {
    const onChange = vi.fn()
    const settings = mergeChartSettings({ candles: { insideColor: '#000000' } })
    expect(settings.candles.insideColor).toBe('#000000')
    render(<ChartSettingsModal open settings={settings} onChange={onChange} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Inside day color' }))
    expect('insideColor' in onChange.mock.calls[0][0].candles).toBe(false)
  })
})
