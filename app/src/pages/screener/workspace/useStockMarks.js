// The color tags of a list's stocks, { SYM: { hex, label } }: the member's own names for the colors.
import { useMemo } from 'react'
import useMyTags from '../../../hooks/useMyTags'
import useTagColors from '../../../hooks/useTagColors'

export default function useStockMarks() {
  const { tags } = useMyTags(), { tagByKey } = useTagColors()
  return useMemo(() => Object.fromEntries(Object.entries(tags).flatMap(([sym, key]) => (tagByKey[key] ? [[sym, tagByKey[key]]] : []))), [tags, tagByKey])
}
