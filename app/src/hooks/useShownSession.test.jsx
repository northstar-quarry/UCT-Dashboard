// Every "Today" in money is the session the prices show, never the calendar day (useShownSession.js).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import useShownSession from './useShownSession'

afterEach(() => { vi.useRealTimers() })

describe('useShownSession', () => {
  it('a page left open over the weekend turns when Monday’s pre-market begins, and not before', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const at = (utc) => act(() => { vi.setSystemTime(new Date(utc)); window.dispatchEvent(new Event('focus')) })
    vi.setSystemTime(new Date('2026-12-18T23:00:00Z'))
    const { result } = renderHook(() => useShownSession())
    expect(result.current).toBe('2026-12-18')
    at('2026-12-19T17:00:00Z')
    expect(result.current).toBe('2026-12-18')
    at('2026-12-21T08:59:00Z')
    expect(result.current).toBe('2026-12-18')
    at('2026-12-21T09:00:30Z')
    expect(result.current).toBe('2026-12-21')
  })
})

describe('who measures a day in money', () => {
  const SRC = join(process.cwd(), 'src')
  const CALL = /(?<!function )\b(?:brokerLiveSummary|buildEquityRows|yourPositionModel|positionToday|buildBook)\(/
  const callers = readdirSync(SRC, { recursive: true }).map((f) => String(f).replaceAll('\\', '/'))
    .filter((f) => /\.jsx?$/.test(f) && !/\.test\.jsx?$|\/zz_/.test(f))
    .map((f) => [f, readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')])
    .filter(([, text]) => CALL.test(text))
  // A module without hooks is handed the day by the one that calls it.
  const PURE = ['pages/charts/widgets/portfolio/portfolioModel.js']

  it('asks useShownSession for the day', () => {
    const names = callers.map(([f]) => f)
    expect(names).toEqual(expect.arrayContaining([
      ...PURE, 'components/tiles/JournalSnapshotTile.jsx', 'pages/charts/widgets/portfolio/usePortfolio.js',
      'pages/journal-2-0/components/HoldingsList.jsx', 'pages/journal-2-0/hooks/useAccountHeadline.js',
    ]))
    expect(callers.filter(([f, text]) => !PURE.includes(f) && !/\buseShownSession\(\)/.test(text)).map(([f]) => f)).toEqual([])
  })
})
