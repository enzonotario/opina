import * as v from 'valibot'
import { ProjectUpdateSchema } from '../../../../../shared/projects'
import { updateProject } from '../../../../utils/projects'
import { requireAdminSession } from '../../../../utils/auth'

export default defineEventHandler(async (event) => {
  await requireAdminSession(event)
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing project id' })
  }

  const body = await readValidatedBody(event, data =>
    v.parse(ProjectUpdateSchema, data),
  )

  return { project: updateProject(id, body) }
})
