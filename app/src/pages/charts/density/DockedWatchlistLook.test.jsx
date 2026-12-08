import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import DockedWatchlistLook from './DockedWatchlistLook'
import { WidgetDockContext, WidgetIdContext } from './widgetDock'

vi.mock('../../watchlist/WatchlistSettingsPanel', () => ({ default: () => <div data-testid="wl-panel" /> }))
vi.mock('../../../hooks/usePlacedTheme', () => ({ default: () => 'dark' }))

const mountIn = (dock, id = 'w1') => render(
  <WidgetDockContext.Provider value={dock}>
    <WidgetIdContext.Provider value={id}>
      <DockedWatchlistLook settingsOverride={null} onSettingsPersist={() => {}} />
    </WidgetIdContext.Provider>
  </WidgetDockContext.Provider>,
)

describe('DockedWatchlistLook (Scanner with no list open)', () => {
  it('shows the look panel only while this widget is docked in the window', () => {
    const slotEl = document.createElement('div')
    expect(mountIn({ dockedId: 'w1', slotEl, open() {} }).queryByTestId('wl-panel')).toBeTruthy()
  })
  it('renders nothing on the board (another widget docked, or no window)', () => {
    const slotEl = document.createElement('div')
    expect(mountIn({ dockedId: 'w2', slotEl, open() {} }).queryByTestId('wl-panel')).toBeNull()
    expect(mountIn(null).queryByTestId('wl-panel')).toBeNull()
  })
})
