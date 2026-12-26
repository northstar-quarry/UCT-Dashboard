// The settings panel hands back whole sets at times (a theme picked for one widget): only what changed is kept.
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/NewsSettingsPanel', () => ({
  default: ({ settings, onChange, extraSections }) => (
    <>
      <button onClick={() => onChange({ ...settings, bg: '#123456' })}>theme</button>
      <button onClick={() => onChange({ rows: 'cards', logos: 'on' })}>rows</button>
      <button onClick={() => onChange({ spark: 'off' })}>no spark</button>
      <p>{extraSections.map(s => s.label).join()}</p>
    </>
  ),
}))
import WidgetSettings from '../WidgetSettings'
import { RESULTS, WHY } from '../widgetTypes'

const open = async (props) => {
  const onOptsChange = vi.fn()
  render(<WidgetSettings type={RESULTS} title="Results" onOptsChange={onOptsChange} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: `${props.title || 'Results'} settings` }))
  await screen.findByText('theme')
  return onOptsChange
}
test('a whole set handed back keeps only the colour that changed, and never the rows', async () => {
  const kept = await open({ list: true, opts: { rows: 'line', settings: { fontSize: 13 } } })
  fireEvent.click(screen.getByText('theme'))
  expect(kept).toHaveBeenCalledWith({ rows: 'line', settings: { fontSize: 13, bg: '#123456' } })
})
test('rows and switches are the list\'s own options, and one that is as it comes is not kept', async () => {
  const kept = await open({ list: true, opts: { spark: true } })
  fireEvent.click(screen.getByText('rows'))
  expect(kept).toHaveBeenLastCalledWith({ spark: true, rows: 'cards' })
  fireEvent.click(screen.getByText('no spark'))
  expect(kept.mock.lastCall[0].spark).toBe(false) // a one-line list shows it until told not to
  expect(screen.getByText('Text size,Rows')).toBeInTheDocument()
})
test('what a list shows until it is told otherwise can be switched off, and is then remembered as off', async () => {
  const kept = await open({ list: true, opts: { rows: 'line' } })
  fireEvent.click(screen.getByText('no spark'))
  expect(kept).toHaveBeenLastCalledWith({ rows: 'line', spark: false })
})
test('a widget that is not a list has no rows to set', async () => {
  await open({ type: WHY, title: 'Why', opts: null })
  expect(screen.getByText('Text size')).toBeInTheDocument()
})
