// One widget of a phone's board on its own: what the page around it goes through while the widget's code is on its way,
// and when it breaks. The page has one waiting place of its own (pages/Screener.jsx), and a widget must never use that:
// it would take the whole page away, title row and all, and start itself over without end (2026-12-23, found on a
// real browser; the other page tests load every widget's code first).
import { Suspense, lazy } from 'react'
import { createPortal } from 'react-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
import { useUctHeaderSlotAlways } from '../../../charts/uctHeaderSlot'

const at = vi.hoisted(() => ({ types: {} }))
vi.mock('../screenerWidgets', () => ({ SCREENER_HOST: at }))
import PhoneWidget from '../phone/PhoneWidget'
import { GROUPS, RESULTS } from '../widgetTypes'

const inTitle = name => function Titled() { const row = useUctHeaderSlotAlways(); return <>{row && createPortal(<b>{name}</b>, row)}<p>its picture</p></> }
const props = () => ({})
const open = (type = GROUPS, more = vi.fn()) => {
  render(<Suspense fallback={<p>the whole page is gone</p>}><h1>The board</h1><PhoneWidget widget={{ id: 'w-1', type, color: 'A' }} shown onOpts={() => {}} onMore={more} /></Suspense>)
  return more
}
beforeEach(() => { at.types = {} })

test('while its code is on its way the page and its title row stay, and then it is drawn', async () => {
  let arrive
  at.types[GROUPS] = { component: lazy(() => new Promise(r => { arrive = () => r({ default: inTitle('The list') }) })), props }
  open()
  expect(screen.queryByText('the whole page is gone')).toBeNull()
  expect(screen.getByRole('heading', { name: 'The board' })).toBeVisible()
  const more = screen.getByRole('button', { name: 'More for Breakdown' })
  expect(more).toBeVisible()
  await act(async () => arrive())
  expect(await screen.findByText('its picture')).toBeInTheDocument()
  expect(screen.getByText('The list')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'More for Breakdown' })).toBe(more)
})
test('one that breaks says so in its own place, is tried again on request, and can still be taken off', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  let broken = true
  at.types[RESULTS] = { component: () => { if (broken) throw new Error('no'); return <p>its picture</p> }, props }
  const more = open(RESULTS)
  expect(screen.getByRole('heading', { name: 'The board' })).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('This widget could not be drawn.')
  fireEvent.click(screen.getByRole('button', { name: 'Move or remove it' }))
  expect(more).toHaveBeenCalledWith('w-1')
  broken = false
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(screen.getByText('its picture')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  quiet.mockRestore()
})
