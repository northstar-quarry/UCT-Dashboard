// Review minor #9: Subscribe's error is announced like every other sign-in screen's.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { it, expect } from 'vitest'
it('Subscribe renders its error with role="alert"', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/pages/Subscribe.jsx'), 'utf8')
  expect(src).toMatch(/className=\{styles\.error\} role="alert"/)
})
