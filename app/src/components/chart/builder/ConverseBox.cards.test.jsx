import { describe, expect, it } from 'vitest'
import { choiceCards } from './ConverseBox'

describe('choiceCards (the door question choices as cards)', () => {
  it('keeps each label with its preview', () => {
    expect(choiceCards([{ label: 'On closing prices', preview: 'Fewer, cleaner signals.' }, { label: 'On wicks' }]))
      .toEqual([{ label: 'On closing prices', preview: 'Fewer, cleaner signals.' }, { label: 'On wicks', preview: '' }])
  })
  it('drops what is not a card, so the plain buttons show', () => {
    expect(choiceCards(null)).toEqual([])
    expect(choiceCards([{ label: '' }, null, { preview: 'x' }])).toEqual([])
  })
})
