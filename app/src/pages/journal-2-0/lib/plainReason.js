/**
 * What to tell a member when a write was refused. A server's own sentence is worth showing ("A property with this name exists
 * already."); a status code, a stack or a list of field errors is not, and neither is "Something went wrong", which says nothing:
 * they give way to `fallback`.
 */
export default function plainReason(error, fallback) {
  if (error instanceof TypeError) return fallback // the request never got an answer
  const text = typeof error === 'string' ? error : error?.message
  const isSentence = typeof text === 'string' && text.length < 240 && /^[A-Z][^{}<>[\]]*\s[a-z]/.test(text) && !/^Something went wrong[^.]*\.?$/.test(text)
    && !/\([1-5]\d\d\)|\b(HTTP|status|code) [1-5]\d\d\b/i.test(text)      // "Request failed (500)"
  return isSentence ? text : fallback
}
