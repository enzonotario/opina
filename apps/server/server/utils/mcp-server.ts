import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import * as v from 'valibot'
import * as z from 'zod/v4'
import { ProjectCreateSchema, ProjectUpdateSchema } from '../../shared/projects'
import { SurveyCreateSchema, SurveyUpdateSchema } from '../../shared/surveys'
import { WebhookCreateSchema, WebhookPatchSchema } from '../../shared/webhooks'
import { getBackupStatus } from './backup'
import { resolveFavicon } from './favicon'
import { enqueueImportJob, getImportJob } from './import-responses'
import {
  assertExportSize,
  assertImportSize,
  MCP_EXPORT_MAX_ROWS,
  requireConfirm,
  responseForMcp,
} from './mcp-helpers'
import {
  createProject,
  deleteProject,
  getProjectOrThrow,
  listProjects,
  rotateProjectKey,
  toProjectDto,
  updateProject,
} from './projects'
import {
  deleteResponse,
  exportResponses,
  findResponseById,
  getResponse,
  listResponses,
  updateResponse,
} from './responses'
import { getAccountStats, getProjectStats } from './stats'
import {
  createSurvey,
  deleteSurvey,
  getSurveyOrThrow,
  listSurveys,
  toSurveyDto,
  updateSurvey,
} from './surveys'
import {
  createWebhook,
  deleteWebhook,
  listWebhooks,
  updateWebhook,
} from './webhooks'

function jsonText(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  }
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  }
}

function catchTool(e: unknown, fallback: string) {
  const err = e as { statusMessage?: string, message?: string }
  return toolError(err.statusMessage || err.message || fallback)
}

const projectIdField = z.string().describe('Project id (prj_…)')
const surveyIdField = z.string().describe('Survey id (srv_…)')
const responseIdField = z.string().describe('Response id (rsp_…)')
const webhookIdField = z.string().describe('Webhook id (whk_…)')
const confirmField = z
  .boolean()
  .describe('Must be true to confirm this destructive action')

/** Fresh MCP server per request (stateless HTTP). */
export function createOpinaMcpServer() {
  const server = new McpServer({
    name: 'opina',
    version: '0.2.0',
  })

  // ── Projects ──────────────────────────────────────────────────────────────

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description:
        'List all Opina projects (id, name, homepage, logoUrl, publicKey, allowedOrigins, settings).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const projects = listProjects().map(p => ({
        id: p.id,
        name: p.name,
        homepage: p.homepage,
        logoUrl: p.logoUrl,
        publicKey: p.publicKey,
        allowedOrigins: p.allowedOrigins,
        settings: p.settings,
      }))
      return jsonText({ projects })
    },
  )

  server.registerTool(
    'get_project',
    {
      title: 'Get project',
      description: 'Fetch one project by id, including settings and publicKey for embeds.',
      inputSchema: { projectId: projectIdField },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId }) => {
      try {
        return jsonText({ project: toProjectDto(getProjectOrThrow(projectId)) })
      } catch (e) {
        return catchTool(e, 'get_project failed')
      }
    },
  )

  server.registerTool(
    'create_project',
    {
      title: 'Create project',
      description:
        'Create an Opina project with a default CSAT survey (trigger: manual, frequency: cooldown 30d). Returns id + publicKey for the embed snippet.',
      inputSchema: {
        name: z.string().min(1).max(120).describe('Project display name'),
        allowedOrigins: z
          .array(z.string())
          .max(50)
          .optional()
          .describe('Allowed embed origins (https://…), one per host'),
        homepage: z.string().optional().describe('Homepage URL'),
        logoUrl: z.string().optional().describe('Logo URL for the admin UI'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const body = v.parse(ProjectCreateSchema, {
          name: args.name,
          allowedOrigins: args.allowedOrigins || [],
          homepage: args.homepage || null,
          logoUrl: args.logoUrl || null,
        })
        const project = createProject(body)
        const surveys = listSurveys(project.id).map(s => ({
          id: s.id,
          name: s.name,
          type: s.type,
          trigger: s.trigger,
          frequency: s.frequency,
          isActive: s.isActive,
        }))
        return jsonText({ project, surveys })
      } catch (e) {
        return catchTool(e, 'create_project failed')
      }
    },
  )

  server.registerTool(
    'update_project',
    {
      title: 'Update project',
      description:
        'Patch project fields: name, allowedOrigins, homepage, logoUrl, settings (shallow-merged). Empty homepage/logoUrl clears them.',
      inputSchema: {
        projectId: projectIdField,
        patch: z
          .record(z.string(), z.unknown())
          .describe('Fields to update (ProjectUpdate shape)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ projectId, patch }) => {
      try {
        const parsed = v.safeParse(ProjectUpdateSchema, patch)
        if (!parsed.success) {
          return toolError(`Invalid patch: ${parsed.issues.map(i => i.message).join('; ')}`)
        }
        return jsonText({ project: updateProject(projectId, parsed.output) })
      } catch (e) {
        return catchTool(e, 'update_project failed')
      }
    },
  )

  server.registerTool(
    'rotate_project_key',
    {
      title: 'Rotate project public key',
      description:
        'Mint a new publicKey (pk_…). Existing widget embeds with the old data-key stop working until updated. Requires confirm: true.',
      inputSchema: {
        projectId: projectIdField,
        confirm: confirmField,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ projectId, confirm }) => {
      const deny = requireConfirm(confirm, 'rotate the project public key')
      if (deny) return toolError(deny)
      try {
        return jsonText({ project: rotateProjectKey(projectId) })
      } catch (e) {
        return catchTool(e, 'rotate_project_key failed')
      }
    },
  )

  server.registerTool(
    'delete_project',
    {
      title: 'Delete project',
      description:
        'Permanently delete a project and cascaded surveys/responses/webhooks. Requires confirm: true.',
      inputSchema: {
        projectId: projectIdField,
        confirm: confirmField,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ projectId, confirm }) => {
      const deny = requireConfirm(confirm, 'permanently delete this project')
      if (deny) return toolError(deny)
      try {
        return jsonText(deleteProject(projectId))
      } catch (e) {
        return catchTool(e, 'delete_project failed')
      }
    },
  )

  // ── Surveys ───────────────────────────────────────────────────────────────

  server.registerTool(
    'list_surveys',
    {
      title: 'List surveys',
      description: 'List surveys for a project (id, type, trigger, frequency, active, question).',
      inputSchema: { projectId: projectIdField },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId }) => {
      try {
        const surveys = listSurveys(projectId).map(s => ({
          id: s.id,
          name: s.name,
          type: s.type,
          trigger: s.trigger,
          frequency: s.frequency,
          isActive: s.isActive,
          question: s.question,
        }))
        return jsonText({ surveys })
      } catch (e) {
        return catchTool(e, 'list_surveys failed')
      }
    },
  )

  server.registerTool(
    'get_survey',
    {
      title: 'Get survey',
      description:
        'Fetch full survey config (texts, appearance, trigger, targeting, frequency).',
      inputSchema: {
        projectId: projectIdField,
        surveyId: surveyIdField,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId, surveyId }) => {
      try {
        return jsonText({
          survey: toSurveyDto(getSurveyOrThrow(projectId, surveyId)),
        })
      } catch (e) {
        return catchTool(e, 'get_survey failed')
      }
    },
  )

  server.registerTool(
    'create_survey',
    {
      title: 'Create survey',
      description: [
        'Create a survey. Types: csat | thumbs | helpful | nps | ces | text.',
        'Defaults: trigger={type:"manual"}, frequency={mode:"once"}, isActive=true.',
        'Page-feedback (helpful) example — embed with data-opina-slot="<surveyId>":',
        JSON.stringify({
          type: 'helpful',
          name: 'Page feedback',
          question: { es: '¿Te resultó útil esta página?', en: 'Was this page helpful?' },
          trigger: { type: 'manual' },
          frequency: { mode: 'once' },
          appearance: { locale: 'es' },
        }),
        'Then place: <div data-opina-slot="srv_…"></div> next to the project widget.js snippet.',
      ].join(' '),
      inputSchema: {
        projectId: projectIdField,
        survey: z
          .record(z.string(), z.unknown())
          .describe('SurveyCreate shape (type + question required; see description)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ projectId, survey }) => {
      try {
        const parsed = v.safeParse(SurveyCreateSchema, survey)
        if (!parsed.success) {
          return toolError(`Invalid survey: ${parsed.issues.map(i => i.message).join('; ')}`)
        }
        const created = createSurvey(projectId, parsed.output)
        return jsonText({
          survey: created,
          embedHint: {
            slot: `<div data-opina-slot="${created.id}"></div>`,
            note: 'Load widget.js with the project publicKey (data-key). Slot mounts this survey inline.',
          },
        })
      } catch (e) {
        return catchTool(e, 'create_survey failed')
      }
    },
  )

  server.registerTool(
    'update_survey',
    {
      title: 'Update survey',
      description:
        'Patch a survey (name, type, question, followUp, thanks, appearance, trigger, targeting, frequency, isActive).',
      inputSchema: {
        projectId: projectIdField,
        surveyId: surveyIdField,
        patch: z
          .record(z.string(), z.unknown())
          .describe('Fields to update (SurveyUpdate shape)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ projectId, surveyId, patch }) => {
      try {
        const parsed = v.safeParse(SurveyUpdateSchema, patch)
        if (!parsed.success) {
          return toolError(`Invalid patch: ${parsed.issues.map(i => i.message).join('; ')}`)
        }
        const survey = updateSurvey(projectId, surveyId, parsed.output)
        return jsonText({ survey })
      } catch (e) {
        return catchTool(e, 'update_survey failed')
      }
    },
  )

  server.registerTool(
    'delete_survey',
    {
      title: 'Delete survey',
      description: 'Permanently delete a survey. Requires confirm: true. Responses remain.',
      inputSchema: {
        projectId: projectIdField,
        surveyId: surveyIdField,
        confirm: confirmField,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ projectId, surveyId, confirm }) => {
      const deny = requireConfirm(confirm, 'permanently delete this survey')
      if (deny) return toolError(deny)
      try {
        return jsonText(deleteSurvey(projectId, surveyId))
      } catch (e) {
        return catchTool(e, 'delete_survey failed')
      }
    },
  )

  // ── Responses ─────────────────────────────────────────────────────────────

  server.registerTool(
    'list_responses',
    {
      title: 'List responses',
      description:
        'List survey responses for a project. Default resolved=false (open only). Screenshots appear as metadata (not binary).',
      inputSchema: {
        projectId: projectIdField,
        resolved: z
          .boolean()
          .optional()
          .describe('Filter by resolved state. Default false (open). Omit with null via all=true.'),
        all: z
          .boolean()
          .optional()
          .describe('If true, ignore resolved filter and return all matching responses.'),
        hasComment: z.boolean().optional().describe('Only responses with/without a comment.'),
        q: z.string().optional().describe('Keyword search in comment text.'),
        path: z.string().optional().describe('Substring match on url path.'),
        surveyId: z.string().optional().describe('Filter by survey id (srv_…).'),
        scores: z
          .array(z.number())
          .optional()
          .describe('Exact score match list (e.g. [1,2] for worst CSAT).'),
        limit: z.number().int().min(1).max(100).optional().describe('Page size (default 50).'),
        offset: z.number().int().min(0).optional().describe('Offset for pagination.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => {
      try {
        const resolvedFilter = args.all
          ? undefined
          : args.resolved === undefined
            ? false
            : args.resolved
        const data = listResponses(args.projectId, {
          resolved: resolvedFilter,
          hasComment: args.hasComment,
          q: args.q,
          path: args.path,
          surveyId: args.surveyId,
          scores: args.scores,
          limit: args.limit ?? 50,
          offset: args.offset ?? 0,
        })
        return jsonText({
          ...data,
          items: data.items.map(responseForMcp),
        })
      } catch (e) {
        return catchTool(e, 'list_responses failed')
      }
    },
  )

  server.registerTool(
    'get_response',
    {
      title: 'Get response',
      description:
        'Fetch one response by projectId + responseId. Screenshot is metadata/adminPath only (no JPEG over MCP).',
      inputSchema: {
        projectId: projectIdField,
        responseId: responseIdField,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId, responseId }) => {
      try {
        return jsonText(responseForMcp(getResponse(projectId, responseId)))
      } catch (e) {
        return catchTool(e, 'get_response failed')
      }
    },
  )

  server.registerTool(
    'find_response',
    {
      title: 'Find response by id',
      description:
        'Lookup a response by rsp_… across all projects (includes projectName). Same screenshot metadata rules as get_response.',
      inputSchema: { responseId: responseIdField },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ responseId }) => {
      try {
        const row = findResponseById(responseId)
        const { projectName, ...response } = row
        return jsonText({
          projectName,
          ...responseForMcp(response),
        })
      } catch (e) {
        return catchTool(e, 'find_response failed')
      }
    },
  )

  server.registerTool(
    'update_response',
    {
      title: 'Update response',
      description:
        'Update resolved state and/or adminNote. When setting resolved=true via MCP, adminNote is required (short decision). Does not change autoResolved.',
      inputSchema: {
        projectId: projectIdField,
        responseId: responseIdField,
        resolved: z.boolean().optional().describe('Set resolved (true) or reopen (false).'),
        adminNote: z
          .string()
          .nullable()
          .optional()
          .describe('Internal note. Required when resolving. Empty string clears the note.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ projectId, responseId, resolved, adminNote }) => {
      try {
        if (resolved === undefined && adminNote === undefined) {
          return toolError('Provide resolved and/or adminNote')
        }
        if (resolved === true) {
          const note = typeof adminNote === 'string' ? adminNote.trim() : ''
          if (!note) {
            return toolError('adminNote is required when resolving a response via MCP')
          }
        }
        const patch: { resolved?: boolean, adminNote?: string | null } = {}
        if (resolved !== undefined) patch.resolved = resolved
        if (adminNote !== undefined) {
          patch.adminNote = adminNote === null || adminNote.trim() === ''
            ? null
            : adminNote.trim()
        }
        return jsonText(responseForMcp(updateResponse(projectId, responseId, patch)))
      } catch (e) {
        return catchTool(e, 'update_response failed')
      }
    },
  )

  server.registerTool(
    'delete_response',
    {
      title: 'Delete response',
      description:
        'Permanently delete a response (and its screenshot file if any). Requires confirm: true.',
      inputSchema: {
        projectId: projectIdField,
        responseId: responseIdField,
        confirm: confirmField,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ projectId, responseId, confirm }) => {
      const deny = requireConfirm(confirm, 'permanently delete this response')
      if (deny) return toolError(deny)
      try {
        return jsonText(deleteResponse(projectId, responseId))
      } catch (e) {
        return catchTool(e, 'delete_response failed')
      }
    },
  )

  server.registerTool(
    'export_responses',
    {
      title: 'Export responses',
      description: [
        'Export responses as CSV or JSON text (not a file download).',
        `Soft limits: max ${MCP_EXPORT_MAX_ROWS} rows and 512KiB UTF-8 body; narrow filters if oversized.`,
      ].join(' '),
      inputSchema: {
        projectId: projectIdField,
        format: z.enum(['csv', 'json']).optional().describe('Export format (default csv).'),
        surveyId: z.string().optional(),
        path: z.string().optional(),
        q: z.string().optional(),
        hasComment: z.boolean().optional(),
        resolved: z.boolean().optional(),
        scores: z.array(z.number()).optional(),
        from: z.number().optional().describe('Unix ms lower bound (inclusive).'),
        to: z.number().optional().describe('Unix ms upper bound (inclusive).'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MCP_EXPORT_MAX_ROWS)
          .optional()
          .describe(`Max rows (default ${MCP_EXPORT_MAX_ROWS}).`),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => {
      try {
        const format = args.format === 'json' ? 'json' : 'csv'
        const file = exportResponses(args.projectId, format, {
          surveyId: args.surveyId,
          path: args.path,
          q: args.q,
          hasComment: args.hasComment,
          resolved: args.resolved,
          scores: args.scores,
          from: args.from,
          to: args.to,
          limit: args.limit ?? MCP_EXPORT_MAX_ROWS,
          offset: 0,
        })
        const oversized = assertExportSize(file.body)
        if (oversized) return toolError(oversized)
        return jsonText({
          format,
          filename: file.filename,
          contentType: file.contentType,
          bytes: Buffer.byteLength(file.body, 'utf8'),
          body: file.body,
        })
      } catch (e) {
        return catchTool(e, 'export_responses failed')
      }
    },
  )

  server.registerTool(
    'import_responses',
    {
      title: 'Import responses from CSV',
      description: [
        'Enqueue a CSV import job (same as admin). Max 5MB UTF-8.',
        'mapping keys: score, comment, date, url, device, visitor (column headers).',
        'Poll with get_import_job.',
      ].join(' '),
      inputSchema: {
        projectId: projectIdField,
        surveyId: surveyIdField,
        csv: z.string().min(1).describe('CSV text (headers + rows)'),
        mapping: z
          .object({
            score: z.string().optional(),
            comment: z.string().optional(),
            date: z.string().optional(),
            url: z.string().optional(),
            device: z.string().optional(),
            visitor: z.string().optional(),
          })
          .optional()
          .describe('Column header mapping; empty strings allowed for unused fields'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const oversized = assertImportSize(args.csv)
        if (oversized) return toolError(oversized)
        const mapping = {
          score: String(args.mapping?.score || ''),
          comment: String(args.mapping?.comment || ''),
          date: String(args.mapping?.date || ''),
          url: String(args.mapping?.url || ''),
          device: String(args.mapping?.device || ''),
          visitor: String(args.mapping?.visitor || ''),
        }
        const job = enqueueImportJob(args.projectId, {
          csv: args.csv,
          surveyId: args.surveyId,
          mapping,
        })
        return jsonText({ job })
      } catch (e) {
        return catchTool(e, 'import_responses failed')
      }
    },
  )

  server.registerTool(
    'get_import_job',
    {
      title: 'Get import job',
      description: 'Poll CSV import job status (queued|running|done|error) and counts.',
      inputSchema: {
        projectId: projectIdField,
        jobId: z.string().describe('Import job id'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId, jobId }) => {
      try {
        return jsonText({ job: getImportJob(projectId, jobId) })
      } catch (e) {
        return catchTool(e, 'get_import_job failed')
      }
    },
  )

  // ── Stats ─────────────────────────────────────────────────────────────────

  server.registerTool(
    'get_project_stats',
    {
      title: 'Get project stats',
      description:
        'CSAT/average/distribution/daily/worst pages/recent comments for one project. days default 30 (1–365).',
      inputSchema: {
        projectId: projectIdField,
        days: z.number().int().min(1).max(365).optional().describe('Window in days (default 30).'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId, days }) => {
      try {
        return jsonText({ stats: getProjectStats(projectId, days ?? 30) })
      } catch (e) {
        return catchTool(e, 'get_project_stats failed')
      }
    },
  )

  server.registerTool(
    'get_instance_stats',
    {
      title: 'Get instance stats',
      description:
        'Account-wide dashboard stats across all projects (totals, daily, by project, recent responses). days default 30 (1–365).',
      inputSchema: {
        days: z.number().int().min(1).max(365).optional().describe('Window in days (default 30).'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ days }) => {
      try {
        return jsonText({ stats: getAccountStats(days ?? 30) })
      } catch (e) {
        return catchTool(e, 'get_instance_stats failed')
      }
    },
  )

  // ── Webhooks ──────────────────────────────────────────────────────────────

  server.registerTool(
    'list_webhooks',
    {
      title: 'List webhooks',
      description:
        'List project webhooks (secret shown as secretTail only — last 4 chars).',
      inputSchema: { projectId: projectIdField },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ projectId }) => {
      try {
        return jsonText({ webhooks: listWebhooks(projectId) })
      } catch (e) {
        return catchTool(e, 'list_webhooks failed')
      }
    },
  )

  server.registerTool(
    'create_webhook',
    {
      title: 'Create webhook',
      description:
        'Create an outbound webhook for response.created. secret min 16 chars (Bearer + HMAC).',
      inputSchema: {
        projectId: projectIdField,
        name: z.string().min(1).max(80).describe('Display name'),
        url: z.string().url().describe('HTTPS (or HTTP) delivery URL'),
        secret: z.string().min(16).max(200).describe('Shared secret (min 16)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const body = v.parse(WebhookCreateSchema, {
          name: args.name,
          url: args.url,
          secret: args.secret,
        })
        return jsonText({ webhook: createWebhook(args.projectId, body) })
      } catch (e) {
        return catchTool(e, 'create_webhook failed')
      }
    },
  )

  server.registerTool(
    'update_webhook',
    {
      title: 'Update webhook',
      description: 'Patch webhook name, url, secret, and/or enabled.',
      inputSchema: {
        projectId: projectIdField,
        webhookId: webhookIdField,
        patch: z
          .record(z.string(), z.unknown())
          .describe('WebhookPatch shape: name?, url?, secret?, enabled?'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ projectId, webhookId, patch }) => {
      try {
        const parsed = v.safeParse(WebhookPatchSchema, patch)
        if (!parsed.success) {
          return toolError(`Invalid patch: ${parsed.issues.map(i => i.message).join('; ')}`)
        }
        return jsonText({ webhook: updateWebhook(projectId, webhookId, parsed.output) })
      } catch (e) {
        return catchTool(e, 'update_webhook failed')
      }
    },
  )

  server.registerTool(
    'delete_webhook',
    {
      title: 'Delete webhook',
      description: 'Permanently delete a webhook. Requires confirm: true.',
      inputSchema: {
        projectId: projectIdField,
        webhookId: webhookIdField,
        confirm: confirmField,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ projectId, webhookId, confirm }) => {
      const deny = requireConfirm(confirm, 'permanently delete this webhook')
      if (deny) return toolError(deny)
      try {
        deleteWebhook(projectId, webhookId)
        return jsonText({ ok: true })
      } catch (e) {
        return catchTool(e, 'delete_webhook failed')
      }
    },
  )

  // ── Helpers / instance (safe subset) ──────────────────────────────────────

  server.registerTool(
    'resolve_favicon',
    {
      title: 'Resolve favicon',
      description:
        'Resolve the best favicon/logo URL for a homepage (same as admin favicon helper).',
      inputSchema: {
        url: z.string().url().describe('Homepage URL (http/https)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ url }) => {
      try {
        const logoUrl = await resolveFavicon(url)
        return jsonText({ logoUrl })
      } catch (e) {
        return catchTool(e, 'resolve_favicon failed')
      }
    },
  )

  server.registerTool(
    'get_backup_status',
    {
      title: 'Get backup status',
      description: [
        'Read-only backup status (enabled, last run, last error).',
        'Does not return S3 credentials or run a backup.',
        'Minting PATs, revoking tokens, and triggering backups remain session-only in the Instance UI',
        '(avoid privilege escalation / DB exfiltration over a PAT).',
      ].join(' '),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      try {
        return jsonText({ backup: getBackupStatus() })
      } catch (e) {
        return catchTool(e, 'get_backup_status failed')
      }
    },
  )

  return server
}
