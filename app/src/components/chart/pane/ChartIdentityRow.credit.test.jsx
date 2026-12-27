// (2026-12-27) The credit CoinGecko's plan requires is a LINK to CoinGecko in a chart's header, and a click on it does not
// drag the widget; every other source note stays plain words.
import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
vi.mock('../SymbolSearch', () => ({ default: () => null }))
import ChartIdentityRow from './ChartIdentityRow'

const row = (sourceNote) => render(
  <ChartIdentityRow sym="ASTERUSD" displayLabel="ASTERUSD" showChange={false} showClock={false} styles={{}} sourceNote={sourceNote} />,
)

test('a note with an address is a link that opens beside the page', () => {
  row({ text: 'Data provided by CoinGecko', title: 't', href: 'https://www.coingecko.com' })
  const a = screen.getByRole('link', { name: 'Data provided by CoinGecko' })
  expect(a).toHaveAttribute('href', 'https://www.coingecko.com')
  expect(a).toHaveAttribute('target', '_blank')
  expect(a).toHaveAttribute('rel', 'noopener noreferrer')
  expect(a).toHaveClass('charts-no-drag')
})

test('a note without one is words', () => {
  row({ text: 'FMP bars', href: null })
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByTestId('chart-source-note')).toHaveTextContent('FMP bars')
})
