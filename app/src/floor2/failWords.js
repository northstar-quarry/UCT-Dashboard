// What a member reads when a Community action fails (top-tier audit round 2: these used to be `alert(e.message)`,
// which showed a server detail such as "Body must be TipTap JSON" or a bare "500", in a dialog the app shells forbid).
// The sentence goes to the app toast (lib/appToast.js). A server detail is passed through ONLY when it is one of the
// sentences written for members (MEMBER_WORDS, matched exactly); everything else gets a sentence from here.
//
// apiCall (pages/community/hooks/useCommunity.js) throws an Error whose message is the server's `detail` and whose
// `status` is the HTTP status; a network failure throws a TypeError with no status.

/** Server details that are already written for a member, shown as they are. */
export const MEMBER_WORDS = Object.freeze([
  "This post can't be published: it breaks the community standards.",   // api/services/ugc_filter.py REFUSAL
  'You are muted',
  'Mentor Desk threads are mentor-only',
  'That post is no longer there',
])

const WHAT = {
  post: 'Your post',
  reply: 'Your reply',
  answer: 'The answer',
}

/** The one sentence for a failed `kind` ('post' | 'reply' | 'answer'). Never the raw error text. */
export function failWords(kind, error) {
  const status = Number(error?.status) || 0
  const detail = typeof error?.message === 'string' ? error.message.trim() : ''
  if (status >= 400 && status < 500 && MEMBER_WORDS.includes(detail)) return detail.endsWith('.') ? detail : `${detail}.`
  const what = WHAT[kind] || 'That'
  if (status === 429) return "You're posting quickly. Wait a minute, then try again."
  if (status === 401) return 'Your session has ended. Sign in again, then try again.'
  if (status === 404) return 'That post is no longer there.'
  if (kind === 'answer' && status === 403) return "Only the post's author or a mentor can mark its answer."
  if (status === 403) return `${what} wasn't sent: you can't post here right now.`
  if (status === 400 && /title/i.test(detail)) return 'Add a title (200 characters at most), then post again.'
  if (status === 400 && /empty/i.test(detail)) return 'Write something first, then post again.'
  if (status >= 400 && status < 500) return `${what} wasn't sent. Check it and try again.`
  return `${what} wasn't sent. Check your connection and try again.`
}
