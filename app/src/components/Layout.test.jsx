import { renderWithProviders, screen, fireEvent, waitFor } from '../test-utils'
import Layout from './Layout'

test('renders nav sidebar and outlet', () => {
  renderWithProviders(
    <Layout>
      <div data-testid="child-content">hello</div>
    </Layout>
  )
  expect(screen.getByTestId('nav-sidebar')).toBeInTheDocument()
  expect(screen.getByTestId('child-content')).toBeInTheDocument()
})

test('the touch nav is ONE door to the menu: no hamburger (the tab bar\'s More is the door)', () => {
  renderWithProviders(
    <Layout>
      <div>child</div>
    </Layout>
  )
  // ⭐ 2026-12-19, owner decision (iOS app plan v2 §14), reversing the 2026-09-01 removal on purpose: the bottom tab
  // bar is back and its 5th tab ("More") opens the one MoreSheet, so the top-left hamburger is gone and the menu still
  // has exactly one door per screen. The bar itself (signed-in only) is railed in mobile/AppTabBar.test.jsx.
  expect(screen.queryByLabelText('Open menu')).toBeNull()
  expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull()
})

// 2026-09-03 discoverability slice — WIRE tests, not component tests: each
// asserts the real CommandPalette dialog appears, not merely that a prop was
// called. A hand-built onOpenPalette spy could stay green through a severed
// paletteRef wire; rendering the whole Layout is what catches that.
describe('Layout — visible search triggers open the real global palette', () => {
  test('desktop NavBar Search row opens it', async () => {
    renderWithProviders(<Layout><div>child</div></Layout>)
    fireEvent.click(screen.getByLabelText('Search — Ctrl+K'))
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument())
  })

  test('mobile top-bar Search button opens the SAME palette', async () => {
    renderWithProviders(<Layout><div>child</div></Layout>)
    fireEvent.click(screen.getByLabelText('Search'))
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument())
  })
})
