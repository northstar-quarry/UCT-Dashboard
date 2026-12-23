// Lane SP: a page whose warm has landed renders on its first frame: the Suspense fallback (the empty box) never draws.
import { Suspense } from 'react'
import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import lazy from './utils/lazyWithRetry'
import { rememberModule } from './routePrefetch'

const Page = () => <p>the page</p>

test('a warmed, remembered page renders synchronously with no fallback', async () => {
  const page = rememberModule(() => Promise.resolve({ default: Page }))
  const Lazy = lazy(page.load, { loaded: page.loaded })
  await page.load() // the warm (a tab press or the idle warm) landed earlier
  const { container } = render(<Suspense fallback={<i data-fallback="" />}><Lazy /></Suspense>)
  expect(container.querySelector('[data-fallback]')).toBe(null)
  expect(container.textContent).toBe('the page')
})

test('an unwarmed page still suspends and then renders (the old path is intact)', async () => {
  const page = rememberModule(() => Promise.resolve({ default: Page }))
  const Lazy = lazy(page.load, { loaded: page.loaded })
  const { container, findByText } = render(<Suspense fallback={<i data-fallback="" />}><Lazy /></Suspense>)
  expect(container.querySelector('[data-fallback]')).not.toBe(null)
  await findByText('the page')
})
