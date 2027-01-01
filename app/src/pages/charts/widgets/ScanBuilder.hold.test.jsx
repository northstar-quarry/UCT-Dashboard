// The Scanner widget's builder keeps its criteria in this page only until the scan is saved: no reload of the page's own while it is open
// (lib/quietReload.js). The widget shows it only while a scan is being built (ScannerWidget.board.test.jsx B3).
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import ScanBuilder from './ScanBuilder'
import { reloadHolds } from '../../../lib/reloadHolds'

it.each([['its criteria are still loading', null], ['open', { categories: [], filters: [] }]])('the builder (%s) holds, and its end lets go', (_, meta) => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ count: 1 }) })))
  try {
    expect(reloadHolds()).toEqual([])
    const { unmount } = render(<ScanBuilder meta={meta} onCancel={() => {}} />)
    expect(reloadHolds()).toEqual(['a scan being built'])
    unmount()
    expect(reloadHolds()).toEqual([])
  } finally { vi.unstubAllGlobals() }
})
