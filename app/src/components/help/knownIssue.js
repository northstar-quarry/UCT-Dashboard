// What a member is told up front when something is known to be wrong (2026-12-26), from GET /api/support/status:
// the owner's own notice first ("Charts are slow right now. We are on it."), else the first part of the service
// that is not working, in the words the status board already prints for it. Pure, in the Help chunks.

/** One line, or '' when all is well or nothing is known. */
export function knownIssueLine(status) {
  const notice = String(status?.notice?.text || '').trim()
  if (notice) return notice
  const parts = Array.isArray(status?.components) ? status.components : []
  const part = parts.find((c) => c && c.name && c.status && c.status !== 'operational')
  if (!part) return ''
  const detail = String(part.detail || '').trim()
  return detail ? `${part.name}: ${detail}` : `${part.name}: not working as it should. We are looking into it.`
}
