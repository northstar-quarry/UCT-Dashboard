/**
 * Review notes that write themselves (lib/reviewDrafts.js): the draft of a day, a week or a month, opened in the Notebook
 * once it is made. `dayItems` and `weekItems` are what a card offers for the piece it shows (MenuButton items), empty where
 * the feature is off. `drafting` while one is made; `failed` is a sentence for the member, or null.
 */
import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import usePreferences from '../../../hooks/usePreferences'
import { dateWord } from '../../../lib/journal-2-0'
import { DAILY_FOLDER_NOTICE, DAILY_TEMPLATE_PREF, queueNotebookNotice } from '../lib/dailyNote'
import { draftDailyReview, draftMonthlyReview, draftWeeklyReview, mondayOfIso, reviewDraftsEnabled, thisMonthIso, todayDayIso } from '../lib/reviewDrafts'
import { compassScope } from './compassScope'

export const DRAFT_FAILED = 'The note could not be drafted. Try again.'

export default function useReviewDrafts(accountId) {
  const navigate = useNavigate()
  const { prefs } = usePreferences()
  const [drafting, setDrafting] = useState(false)
  const [failed, setFailed] = useState(null)
  const enabled = reviewDraftsEnabled()
  const templateId = prefs?.[DAILY_TEMPLATE_PREF] || ''

  const run = useCallback(async (make) => {
    setDrafting(true)
    setFailed(null)
    try {
      const { note, created } = await make(compassScope(accountId))
      // A draft that MADE the day's note says where it went, in the Notebook.
      if (created) queueNotebookNotice(DAILY_FOLDER_NOTICE, { noteId: note.id })
      navigate(`/journal/notebook?note=${encodeURIComponent(note.id)}`)
    } catch (e) {
      // `memberMessage` is a sentence the door wrote for the member (the note is still syncing).
      setFailed(e?.memberMessage || DRAFT_FAILED)
    } finally {
      setDrafting(false)
    }
  }, [accountId, navigate])

  /** `shown`: the day of the recap on screen; today is offered beside it. */
  const dayItems = useCallback((shown = null) => {
    if (!enabled) return []
    // The day's note is made like the Notebook makes it: from the member's daily template, with today's plan lines.
    const draft = (day) => () => run((account) => draftDailyReview({ accountId: account, day, templateId, seedToday: true }))
    const today = todayDayIso()
    return [
      shown && shown !== today && { label: 'Draft in that day’s note', icon: 'edit', run: draft(shown) },
      { label: 'Draft in today’s note', icon: 'edit', run: draft(today) },
    ].filter(Boolean)
  }, [enabled, run, templateId])

  /** `shown`: the Monday of the review on screen; this week and this month are offered beside it. */
  const weekItems = useCallback((shown = null) => {
    if (!enabled) return []
    const week = (weekStart) => () => run((account) => draftWeeklyReview({ accountId: account, weekStart }))
    const now = mondayOfIso()
    return [
      shown && shown !== now && { label: `Draft a note for the week of ${dateWord(shown)}`, icon: 'edit', run: week(shown) },
      { label: 'Draft a note for this week', icon: 'edit', run: week(now) },
      { label: 'Draft a note for this month', icon: 'edit', run: () => run((account) => draftMonthlyReview({ accountId: account, month: thisMonthIso() })) },
    ].filter(Boolean)
  }, [enabled, run])

  return { drafting, failed, dayItems, weekItems }
}
