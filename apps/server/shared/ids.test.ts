import { describe, expect, it } from 'vitest'
import { parseResponseId } from './ids'

describe('parseResponseId', () => {
  it('accepts a full rsp_ id', () => {
    expect(parseResponseId('rsp_vuk7zmrcow0l5kry')).toBe('rsp_vuk7zmrcow0l5kry')
  })

  it('normalizes case and trims', () => {
    expect(parseResponseId('  RSP_VUK7ZMRCOW0L5KRY  ')).toBe('rsp_vuk7zmrcow0l5kry')
  })

  it('rejects partial or unrelated terms', () => {
    expect(parseResponseId('rsp_vuk7')).toBeNull()
    expect(parseResponseId('prj_vuk7zmrcow0l5kry')).toBeNull()
    expect(parseResponseId('Dashboard')).toBeNull()
    expect(parseResponseId('')).toBeNull()
  })
})
