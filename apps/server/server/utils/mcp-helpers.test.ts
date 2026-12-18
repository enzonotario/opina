import { describe, expect, it } from 'vitest'
import {
  assertExportSize,
  assertImportSize,
  MCP_EXPORT_MAX_BYTES,
  MCP_IMPORT_MAX_BYTES,
  requireConfirm,
  responseForMcp,
  screenshotMeta,
} from './mcp-helpers'
import type { ResponseDto } from './responses'

function sampleResponse(overrides: Partial<ResponseDto> = {}): ResponseDto {
  return {
    id: 'rsp_abc',
    projectId: 'prj_xyz',
    surveyId: 'srv_1',
    score: 4,
    comment: 'ok',
    urlPath: '/docs',
    urlHost: 'example.com',
    locale: 'es',
    device: 'desktop',
    visitorId: 'vis_1',
    metadata: {},
    screenshotPath: null,
    resolved: false,
    autoResolved: false,
    resolvedAt: null,
    adminNote: null,
    createdAt: 1,
    ...overrides,
  }
}

describe('requireConfirm', () => {
  it('allows only confirm === true', () => {
    expect(requireConfirm(true, 'delete')).toBeNull()
    expect(requireConfirm(false, 'delete')).toMatch(/confirm: true/)
    expect(requireConfirm(undefined, 'delete')).toMatch(/confirm: true/)
    expect(requireConfirm('true', 'delete')).toMatch(/confirm: true/)
  })
})

describe('export/import size guards', () => {
  it('accepts bodies under the limit', () => {
    expect(assertExportSize('a'.repeat(100))).toBeNull()
    expect(assertImportSize('col\n1')).toBeNull()
  })

  it('rejects oversized export', () => {
    const body = 'x'.repeat(MCP_EXPORT_MAX_BYTES + 1)
    expect(assertExportSize(body)).toMatch(/Export is/)
  })

  it('rejects oversized import', () => {
    const csv = 'x'.repeat(MCP_IMPORT_MAX_BYTES + 1)
    expect(assertImportSize(csv)).toMatch(/CSV is/)
  })
})

describe('screenshot metadata', () => {
  it('reports missing screenshots', () => {
    const meta = screenshotMeta(sampleResponse())
    expect(meta.available).toBe(false)
    expect(meta.adminPath).toBeNull()
  })

  it('exposes admin path without binary bytes', () => {
    const response = sampleResponse({ screenshotPath: 'shots/a.jpg' })
    const meta = screenshotMeta(response)
    expect(meta.available).toBe(true)
    expect(meta.path).toBe('shots/a.jpg')
    expect(meta.adminPath).toBe(
      '/api/admin/projects/prj_xyz/responses/rsp_abc/screenshot',
    )
    const shaped = responseForMcp(response)
    expect(shaped).not.toHaveProperty('screenshotPath')
    expect(shaped.screenshot).toEqual(meta)
  })
})
