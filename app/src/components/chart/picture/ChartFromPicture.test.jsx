// Chart Settings → Create from picture, through the real window and the real template writers: only the network answer is
// a stand-in (the shape `api/services/chart_from_picture.py` sends).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ChartFromPicture from './ChartFromPicture'
import { freeName } from './pictureTemplate'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import { ZETA } from './zetaPicture.fixture'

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

  it('the inside day color can be switched off again by hand', () => {
    const onChange = vi.fn()
    const settings = mergeChartSettings({ candles: { insideColor: '#000000' } })
    expect(settings.candles.insideColor).toBe('#000000')
    render(<ChartSettingsModal open settings={settings} onChange={onChange} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Inside day color' }))
    expect('insideColor' in onChange.mock.calls[0][0].candles).toBe(false)
  })
})
