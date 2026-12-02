// useTagColors.js — TAG_COLORS merged with user-customized labels from preferences
import { useMemo } from 'react'
import { TAG_COLORS } from '../constants/tagColors'
import usePreferences from './usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['tag_labels']

// `enabled` defaults to true (see usePreferences.js) and is threaded straight
// through — every existing caller omits it and is unaffected.
export default function useTagColors(enabled = true) {
  const { prefs, setPref } = usePreferences(enabled, { keys: PREF_KEYS })

  const tagColors = useMemo(() => {
    let custom = {}
    try { custom = JSON.parse(prefs.tag_labels || '{}') } catch {}
    return TAG_COLORS.map(tc => ({
      ...tc,
      label: custom[tc.key] || tc.label,
    }))
  }, [prefs.tag_labels])

  const tagByKey = useMemo(
    () => Object.fromEntries(tagColors.map(t => [t.key, t])),
    [tagColors]
  )

  const setTagLabel = (key, label) => {
    let current = {}
    try { current = JSON.parse(prefs.tag_labels || '{}') } catch {}
    const next = { ...current, [key]: label }
    setPref('tag_labels', JSON.stringify(next))
  }

  return { tagColors, tagByKey, setTagLabel }
}
