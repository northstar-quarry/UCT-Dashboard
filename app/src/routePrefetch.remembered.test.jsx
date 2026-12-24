// Lane SP: a page whose warm has landed renders on its first frame: the Suspense fallback (the empty box) never draws.
import { Suspense } from 'react'
import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import lazy from './utils/lazyWithRetry'

const Page = () => <p>the page</p>

test('a warmed page (Page.load landed) renders synchronously with no fallback', async () => {
  const Lazy = lazy(() => Promise.resolve({ default: Page }))
  await Lazy.load() // the warm (a tab press, the idle warm, the boot prefetch) landed earlier
  const { container } = render(<Suspense fallback={<i data-fallback="" />}><Lazy /></Suspense>)
  expect(container.querySelector('[data-fallback]')).toBe(null)
  expect(container.textContent).toBe('the page')
})

test('an unwarmed page still suspends and then renders (the old path is intact)', async () => {
  const Lazy = lazy(() => Promise.resolve({ default: Page }))
  const { container, findByText } = render(<Suspense fallback={<i data-fallback="" />}><Lazy /></Suspense>)
  expect(container.querySelector('[data-fallback]')).not.toBe(null)
  await findByText('the page')
})
