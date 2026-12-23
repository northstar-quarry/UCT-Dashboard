// QA pass 2 (2026-12-21), owner decision 2: the Privacy Policy and Terms are shown inside the iPhone, iPad and Android
// apps, so they must not read as a purchase path there (App Review 3.1.1 / Play payments policy). Payments are named as
// processed by "our payment provider on the web; the apps do not sell" plans; Stripe is named once, in Privacy's
// processor list, where the disclosure is legally needed. Android push (Google FCM) is disclosed next to Apple's.
import { renderWithProviders } from '../test-utils'
import Privacy from './Privacy'
import Terms from './Terms'

const text = (el) => el.textContent.replace(/\s+/g, ' ')

test('Privacy: app-neutral payments, Stripe only in the processor list, Google FCM beside Apple', () => {
  const { container } = renderWithProviders(<Privacy />)
  const t = text(container)
  expect(t).toMatch(/processed by our payment provider on the website; the iPhone, iPad and Android apps do not sell plans or take payments/)
  expect(t.match(/Stripe/g)).toHaveLength(1)
  expect(t).toMatch(/Stripe — payment processing for plans bought on the website/)
  expect(t).toMatch(/Google — delivers push notifications to the Android app \(Firebase Cloud Messaging\)/)
  expect(t).toMatch(/Apple — delivers push notifications to the iPhone and iPad app/)
  expect(t).not.toMatch(/subscri|free trial/i)
  expect(t).toMatch(/Last updated: December 22, 2026/)
})

test('Terms: no Stripe, subscribe or free-trial wording; the apps do not sell plans', () => {
  const { container } = renderWithProviders(<Terms />)
  const t = text(container)
  expect(t).not.toMatch(/Stripe|subscri|free trial/i)
  expect(t).toMatch(/the iPhone, iPad and Android apps do not sell plans or take payments/)
  expect(t).toMatch(/Last updated: December 21, 2026/)
})
