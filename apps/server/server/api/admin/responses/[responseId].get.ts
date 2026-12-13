import { parseResponseId } from '#shared/ids'
import { requireAdminSession } from '../../../utils/auth'
import { findResponseById } from '../../../utils/responses'

export default defineEventHandler(async (event) => {
  await requireAdminSession(event)
  const responseId = parseResponseId(getRouterParam(event, 'responseId') || '')
  if (!responseId) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid response id' })
  }
  return findResponseById(responseId)
})
