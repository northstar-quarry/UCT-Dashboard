/**
 * A chart that is one card on a Journal board (a phone's) registers with the joystick as a GUEST: the page's own actions come first,
 * whichever of the two arrives last. With one slot the chart won, and the open positions beside it lost Move stop, Breakeven and Close.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { HubProvider, useHub } from './HubContext'
import { modesById } from './registry'
import useHubMode from './useHubMode'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const codeOf = (file) => readFileSync(path.join(HERE, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

function Positions() { useHubMode(modesById.journal); return null }
function BoardChart() { useHubMode(modesById.chart, { guest: true }); return null }
function Offered() { return <output>{useHub().activeModeConfig?.id ?? 'none'}</output> }

const page = ({ first = null, second = null, at = '/journal/trades' }) => (
  <MemoryRouter initialEntries={[at]}><HubProvider>{first}{second}<Offered /></HubProvider></MemoryRouter>
)
const offered = () => screen.getByRole('status').textContent

describe('a section on another page\'s board', () => {
  it('leaves the joystick to the page, whichever of the two arrives last', () => {
    const { rerender } = render(page({ first: <Positions /> }))
    expect(offered()).toBe('journal')
    rerender(page({ first: <Positions />, second: <BoardChart /> }))
    expect(offered()).toBe('journal')
    rerender(page({ second: <BoardChart /> }))
    expect(offered(), 'the page has nothing of its own now: the chart stands in').toBe('chart')
    rerender(page({ first: <Positions />, second: <BoardChart /> }))
    expect(offered()).toBe('journal')
    rerender(page({ first: <Positions /> }))
    expect(offered()).toBe('journal')
  })

  it('is offered where the page has none, and goes with its card', () => {
    const { rerender } = render(page({ second: <BoardChart />, at: '/journal/calendar' }))
    expect(offered()).toBe('chart')
    rerender(page({ at: '/journal/calendar' }))
    expect(offered()).toBe('none')
  })

  it('is what the phone chart is when it is one card of a board, and only then', () => {
    expect(codeOf('../pages/charts/mobile/MobileChartsApp.jsx')).toMatch(/useChartHubSection\(\{[^}]*\bguest: embedded\b/)
    expect(codeOf('sections/chartSection.js')).toMatch(/useHubMode\(config, \{ guest \}\)/)
  })
})
