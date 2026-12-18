import type { ResponseDto } from './responses'

/** Soft cap for MCP export payload size (UTF-8 bytes). */
export const MCP_EXPORT_MAX_BYTES = 512 * 1024

/** Soft cap for MCP CSV import payload size (UTF-8 bytes). Matches admin 5MB. */
export const MCP_IMPORT_MAX_BYTES = 5 * 1024 * 1024

/** Max rows requested via MCP export (exportResponses still caps at 10_000). */
export const MCP_EXPORT_MAX_ROWS = 2000

export function requireConfirm(confirm: unknown, action: string): string | null {
  if (confirm === true) return null
  return `Pass confirm: true to ${action}`
}

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

export function assertExportSize(body: string): string | null {
  const bytes = utf8ByteLength(body)
  if (bytes > MCP_EXPORT_MAX_BYTES) {
    return `Export is ${bytes} bytes (limit ${MCP_EXPORT_MAX_BYTES}). Narrow filters or use format=csv with fewer rows.`
  }
  return null
}

export function assertImportSize(csv: string): string | null {
  const bytes = utf8ByteLength(csv)
  if (bytes > MCP_IMPORT_MAX_BYTES) {
    return `CSV is ${bytes} bytes (limit ${MCP_IMPORT_MAX_BYTES})`
  }
  return null
}

/**
 * Screenshot binary is session-only in the admin API.
 * MCP returns presence + relative admin path (not the JPEG bytes).
 */
export function screenshotMeta(response: ResponseDto) {
  const available = Boolean(response.screenshotPath)
  return {
    available,
    path: response.screenshotPath,
    adminPath: available
      ? `/api/admin/projects/${response.projectId}/responses/${response.id}/screenshot`
      : null,
    note: available
      ? 'Screenshot bytes are only available via the admin session UI/API, not over MCP PAT.'
      : null,
  }
}

export function responseForMcp(response: ResponseDto) {
  return {
    id: response.id,
    projectId: response.projectId,
    surveyId: response.surveyId,
    score: response.score,
    comment: response.comment,
    urlPath: response.urlPath,
    urlHost: response.urlHost,
    locale: response.locale,
    device: response.device,
    visitorId: response.visitorId,
    metadata: response.metadata,
    resolved: response.resolved,
    autoResolved: response.autoResolved,
    resolvedAt: response.resolvedAt,
    adminNote: response.adminNote,
    createdAt: response.createdAt,
    screenshot: screenshotMeta(response),
  }
}
