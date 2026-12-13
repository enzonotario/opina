/** Full response id: rsp_ + 16 lowercase alphanumerics (nanoid alphabet). */
const RESPONSE_ID_RE = /^rsp_[0-9a-z]{16}$/i

/** Extract a response id from a search term (exact match after trim). */
export function parseResponseId(term: string): string | null {
  const trimmed = term.trim()
  if (!RESPONSE_ID_RE.test(trimmed)) return null
  return trimmed.toLowerCase()
}
