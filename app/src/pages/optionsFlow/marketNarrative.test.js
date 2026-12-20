import { narrativeText, NARRATIVE_UNAVAILABLE } from './marketNarrative'

test('the server placeholder is no narrative', () => {
  expect(narrativeText({ narrative: NARRATIVE_UNAVAILABLE })).toBeNull()
})
test('a real summary is shown', () => {
  expect(narrativeText({ narrative: ' Stocks rose. ' })).toBe('Stocks rose.')
})
test('empty, missing or malformed is none', () => {
  expect(narrativeText({ narrative: '' })).toBeNull()
  expect(narrativeText(null)).toBeNull()
  expect(narrativeText({ narrative: 3 })).toBeNull()
})
test('the placeholder is the one the server sends', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const src = fs.readFileSync(path.resolve(process.cwd(), '..', 'api', 'schwab_router.py'), 'utf8')
  expect(src).toContain(`"${NARRATIVE_UNAVAILABLE}"`)
})
