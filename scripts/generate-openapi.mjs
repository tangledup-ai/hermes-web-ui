#!/usr/bin/env node
/**
 * Auto-generate OpenAPI specification from existing Koa routes and controllers
 *
 * This script scans both route files and controller files to generate comprehensive
 * OpenAPI documentation without requiring code changes or decorators.
 */

import { readFileSync, writeFileSync, readdirSync } from 'fs'
import { resolve, join } from 'path'
import { fileURLToPath } from 'url'
import { canonicalPathForLegacy, realtimeLegacyPaths } from '../packages/server/src/modules/studio/middleware/legacy-paths.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const rootDir = resolve(__dirname, '..')
const routesDir = join(rootDir, 'packages/server/src/routes')
const controllersDir = join(rootDir, 'packages/server/src/controllers')
const publicPaths = new Set(['/health', '/livez', '/webhook', '/api/auth/status', '/api/auth/login', '/api/studio/mcu/audio/:file'])

// OpenAPI template
const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Hermes Web UI API',
    description: 'BFF server API for Hermes Web UI — chat sessions, scheduled jobs, platform channels, model management, skills, memory, logs, file browser, group chat, and terminal.',
    version: '0.5.9',
  },
  servers: [
    { url: 'http://localhost:8648', description: 'Local development' },
  ],
  tags: [],
  paths: {},
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'API Token',
      },
    },
    schemas: {},
    responses: {},
  },
}

// Tag mappings based on route directories
const tagMappings = {
  'routes/hermes/sessions.ts': { name: 'Sessions', description: 'Chat session management' },
  'routes/hermes/profiles.ts': { name: 'Profiles', description: 'Hermes profile management' },
  'routes/hermes/stt.ts': { name: 'Speech input', description: 'Recording transcription, model management and speech sessions' },
  'routes/hermes/gateways.ts': { name: 'Gateways', description: 'Gateway process management' },
  'routes/hermes/models.ts': { name: 'Models', description: 'Model configuration' },
  'routes/hermes/providers.ts': { name: 'Providers', description: 'Model provider management' },
  'routes/hermes/skills.ts': { name: 'Skills', description: 'Skill browsing and management' },
  'routes/hermes/memory.ts': { name: 'Memory', description: 'Agent memory files' },
  'routes/hermes/logs.ts': { name: 'Logs', description: 'Log file access' },
  'routes/hermes/jobs.ts': { name: 'Jobs', description: 'Scheduled job management' },
  'routes/hermes/cron-history.ts': { name: 'Jobs', description: 'Cron job history' },
  'routes/hermes/weixin.ts': { name: 'Weixin', description: 'WeChat QR code login' },
  'routes/hermes/codex-auth.ts': { name: 'Codex Auth', description: 'OpenAI Codex OAuth' },
  'routes/hermes/nous-auth.ts': { name: 'Nous Auth', description: 'Nous Research OAuth' },
  'routes/hermes/copilot-auth.ts': { name: 'Copilot Auth', description: 'GitHub Copilot OAuth' },
  'routes/hermes/group-chat.ts': { name: 'Group Chat', description: 'Group chat management' },
  'routes/hermes/chat-run.ts': { name: 'Chat', description: 'Chat run and streaming' },
  'routes/hermes/config.ts': { name: 'Config', description: 'Configuration management' },
  'routes/hermes/files.ts': { name: 'Files', description: 'Hermes file browser' },
  'routes/hermes/download.ts': { name: 'Download', description: 'File download' },
  'routes/hermes/terminal.ts': { name: 'Terminal', description: 'WebSocket terminal' },
  'routes/hermes/proxy.ts': { name: 'Proxy', description: 'Gateway proxy' },
  'routes/health.ts': { name: 'Health', description: 'Health check' },
  'routes/update.ts': { name: 'Update', description: 'Self-update management' },
  'routes/upload.ts': { name: 'Upload', description: 'File upload' },
  'routes/speech-practice.ts': { name: 'Speech Practice', description: 'Profile-scoped practice analysis and report storage' },
  'routes/realtime.ts': { name: 'Realtime Voice', description: 'Profile-scoped realtime model settings' },
  'routes/meeting-asr.ts': { name: 'Meeting ASR', description: 'Meeting transcription and H618 consent' },
  'routes/meeting-storage.ts': { name: 'Meeting Storage', description: 'Account and Profile scoped meeting metadata' },
  'routes/webhook.ts': { name: 'Webhook', description: 'Incoming webhooks' },
  'routes/auth.ts': { name: 'Auth', description: 'Authentication management' },
}

// Extract route definitions from route files
function scanRoutes() {
  const paths = {}

  // Scan hermes routes
  const hermesRoutesDir = join(routesDir, 'hermes')
  const hermesRouteFiles = readdirSync(hermesRoutesDir).filter(f => f.endsWith('.ts'))

  for (const file of hermesRouteFiles) {
    const routePath = join('hermes', file)
    const tagInfo = tagMappings[`routes/${routePath}`]
    if (tagInfo) {
      scanRouteFile(join(hermesRoutesDir, file), tagInfo, paths)
    }
  }

  // Scan top-level routes
  for (const [routeFile, tagInfo] of Object.entries(tagMappings)) {
    if (!routeFile.startsWith('routes/hermes/')) {
      const filePath = join(routesDir, routeFile.replace('routes/', ''))
      try {
        scanRouteFile(filePath, tagInfo, paths)
      } catch (e) {
        // File might not exist, skip
      }
    }
  }

  return paths
}

function scanRouteFile(filePath, tagInfo, paths) {
  const content = readFileSync(filePath, 'utf-8')

  // Pattern 1: controller functions - sessionRoutes.get('/path', ctrl.method)
  const ctrlRouteRegex = /\w+Routes?\.(get|post|put|delete|patch)\(['"]([^'"]+)['"],\s*(?:requireSuperAdmin,\s*)?ctrl\.(\w+)/g

  let match
  while ((match = ctrlRouteRegex.exec(content)) !== null) {
    const [, method, path, controllerMethod] = match
    addEndpoint(paths, method, path, controllerMethod, tagInfo, content, match.index)
  }

  // Pattern 2: inline functions - groupChatRoutes.post('/path', async (ctx) => {...})
  const inlineRouteRegex = /\w+Routes?\.(get|post|put|delete|patch)\(['"]([^'"]+)['"],\s*async\s*\(ctx\)/g

  while ((match = inlineRouteRegex.exec(content)) !== null) {
    const [, method, path] = match
    const controllerMethod = generateOperationIdFromPath(path, method)
    addEndpoint(paths, method, path, controllerMethod, tagInfo, content, match.index)
  }
}

function addEndpoint(paths, method, path, controllerMethod, tagInfo, content, matchIndex) {
  // Clean path parameters
  const openapiPath = path
    .replace(/:([^/]+)/g, '{$1}')
    .replace(/\*\*([^/]*)/g, '{$1}')

  if (!paths[openapiPath]) {
    paths[openapiPath] = {}
  }

  // Generate operation ID
  const operationId = `${controllerMethod}`

  // Generate description from JSDoc comments above the route
  const precedingContent = content.substring(Math.max(0, matchIndex - 500), matchIndex)
  const description = extractJsDocDescription(precedingContent) || `${method.toUpperCase()} ${path}`

  paths[openapiPath][method] = {
    tags: [tagInfo.name],
    summary: generateSummary(path, method, controllerMethod),
    description,
    operationId,
    security: publicPaths.has(path) ? [] : [{ BearerAuth: [] }],
    responses: generateResponses(path, method),
  }

  if (path === '/livez') {
    paths[openapiPath][method].responses = {
      '200': {
        description: 'Studio HTTP process is reachable',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['status'],
              properties: { status: { type: 'string', enum: ['ok'] } },
            },
          },
        },
      },
    }
  }

  const operation = paths[openapiPath][method]
  if (tagInfo.name === 'Speech input') describeSpeechOperation(operation, path, method)
  if (tagInfo.name === 'Meeting ASR' || tagInfo.name === 'Meeting Storage' || tagInfo.name === 'Realtime Voice' || tagInfo.name === 'Speech Practice') describeMeetingOperation(operation, path, method)
}

function describeMeetingOperation(operation, path, method) {
  const json = schema => ({ 'application/json': { schema } })
  const profile = { type: 'string' }
  operation.parameters = [
    { name: 'X-Hermes-Profile', in: 'header', schema: profile, description: 'Selected authorized Profile' },
    { name: 'profile', in: 'query', schema: profile, description: 'May select the Profile when the header is omitted. If both are supplied they must agree.' },
  ]
  operation.responses[401] = { description: 'A valid Studio login session is required' }
  operation.responses[403] = { description: 'Profile is unavailable for the account or Profile selectors disagree' }

  if (path === '/api/studio/meeting-asr/status' || path === '/api/studio/meeting-asr/start') {
    delete operation.responses[404]
    const properties = { isRunning: { type: 'boolean' }, error: { type: 'string', nullable: true } }
    for (const key of ['asrPort', 'diarizePort', 'pid', 'uptime']) properties[key] = { type: 'integer', nullable: true }
    if (method === 'post') {
      properties.status = { type: 'string', enum: ['already_running', 'error'] }
      operation.requestBody = { content: json({ type: 'object', additionalProperties: false }) }
    }
    const content = json({ type: 'object', required: Object.keys(properties), properties })
    operation.responses[200] = { description: 'Realtime transcription availability for the authorized Profile', content }
    if (method === 'post') {
      operation.parameters.push({ name: 'X-Keli-Device', in: 'header', schema: { type: 'string', enum: ['h618'] } })
      operation.responses[403] = { description: 'Profile permission or H618 transcription consent required' }
      operation.responses[503] = { description: 'DashScope configuration is unavailable', content }
    }
    return
  }

  if (path === '/api/studio/realtime/agent-query') {
    delete operation.responses[404]
    operation.requestBody = { required: true, content: json({ type: 'object', required: ['question'],
      properties: { question: { type: 'string', maxLength: 4000 }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 65000 } } }) }
    operation.responses[200] = { description: 'A single Profile agent answer', content: json({
      type: 'object', required: ['ok', 'text'], properties: { ok: { type: 'boolean', enum: [true] }, text: { type: 'string', maxLength: 16384 } },
    }) }
    operation.responses[429] = { description: 'Agent or speech capacity exhausted' }
    operation.responses[502] = { description: 'Profile gateway returned an invalid or unsuccessful answer' }
    operation.responses[503] = { description: 'Profile gateway unavailable' }
    operation.responses[504] = { description: 'Profile agent timed out' }
    return
  }

  if (path === '/api/studio/realtime/terminal-command') {
    delete operation.responses[404]
    operation.requestBody = { required: true, content: json({ type: 'object', required: ['command'], additionalProperties: false,
      properties: {
        command: { type: 'string', maxLength: 512, description: 'Read-only diagnostic: printf, echo, pwd, uname or ls' },
        args: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 4000 } },
      },
    }) }
    operation.responses[200] = { description: 'Profile-scoped diagnostic', content: json({ type: 'object',
      required: ['ok', 'exitCode', 'stdout', 'stderr', 'truncated'],
      properties: { ok: { type: 'boolean' }, exitCode: { type: 'integer' }, stdout: { type: 'string' },
        stderr: { type: 'string' }, truncated: { type: 'boolean' } },
    }) }
    operation.responses[403] = { description: 'Profile access denied or diagnostic outside the allowed scope' }
    operation.responses[404] = { description: 'Diagnostic directory is unavailable' }
    return
  }

  if (path.startsWith('/api/studio/speech-practice/')) {
    delete operation.responses[404]
    const accepted = { type: 'boolean', enum: [true] }
    function result(properties) {
      return json({ type: 'object', required: ['ok', ...Object.keys(properties)], properties: { ok: accepted, ...properties } })
    }
    if (path.endsWith('/report')) {
      operation.requestBody = { required: true, content: json({ type: 'object', required: ['markdown'],
        properties: { markdown: { type: 'string', maxLength: 524288 }, suggestedName: { type: 'string' } } }) }
      operation.responses[200] = { description: 'Saved report. The opaque path is accepted by the Studio download route.',
        content: result({ path: { type: 'string' }, fileName: { type: 'string' } }) }
    } else {
      operation.parameters.push({ name: 'stream', in: 'query', schema: { type: 'boolean' } })
      const media = { type: 'string', format: 'byte' }
      operation.requestBody = { required: true, content: json({ type: 'object', required: ['config'], properties: {
        config: { type: 'object', properties: {
          language: { type: 'string' }, direction: { type: 'string' }, difficulty: { type: 'string' }, durationMinutes: { type: 'number', maximum: 120 },
          skill: { type: 'object' },
        } },
        turns: { type: 'array', items: { type: 'object', required: ['role', 'text'], properties: {
          role: { type: 'string', enum: ['user', 'assistant'] }, text: { type: 'string' },
        } } },
        feedback: { type: 'array', items: { type: 'object' } },
        audioSegments: { type: 'array', maxItems: 12, items: { type: 'object', required: ['index', 'wavBase64'], properties: {
          index: { type: 'integer', minimum: 0 }, text: { type: 'string' }, wavBase64: media,
        } } },
        frames: { type: 'array', maxItems: 6, items: { type: 'string', description: 'Base64 JPEG or a JPEG data URL' } },
        model: { type: 'string' }, stream: { type: 'boolean' },
        apiKey: { type: 'string', writeOnly: true, description: 'Legacy client field. Credentials are loaded from the authorized Profile.' },
      } }) }
      operation.responses[200] = { description: 'Practice analysis Markdown or a stream of meta, delta, done and error events',
        content: { ...result({ markdown: { type: 'string' } }), 'text/event-stream': { schema: { type: 'string' } } } }
      operation.responses[502] = { description: 'Practice provider returned an unsuccessful response' }
      operation.responses[503] = { description: 'Practice provider is unavailable' }
      operation.responses[504] = { description: 'Practice analysis timed out' }
    }
    operation.responses[413] = { description: 'Report, analysis, or media exceeds an input limit' }
    operation.responses[415] = { description: 'Expected uncompressed JSON' }
    return
  }

  if (path === '/api/studio/realtime-model/settings') {
    const settingFields = {
      model: { type: 'string' }, voice: { type: 'string' },
      asrProvider: { type: 'string', enum: ['dashscope', 'minimax'] },
      minimaxAsrModel: { type: 'string' }, minimaxBaseUrl: { type: 'string' },
    }
    const settings = { type: 'object', additionalProperties: false, properties: settingFields }
    const maskedSecret = { type: 'string', enum: ['[stored]'] }
    const stored = {
      type: 'object', nullable: true, required: ['profile', 'settings', 'secrets', 'updatedAt'],
      properties: {
        profile: { type: 'string' }, settings, createdAt: { type: 'integer' }, updatedAt: { type: 'integer' },
        secrets: { type: 'object', properties: { apiKey: maskedSecret, minimaxApiKey: maskedSecret } },
      },
    }
    delete operation.responses[404]
    operation.responses[200] = method === 'delete'
      ? { description: 'Saved realtime settings removed', content: json({ type: 'object', properties: { success: { type: 'boolean' } } }) }
      : { description: 'Profile realtime settings and credential markers',
        content: json({ type: 'object', required: ['setting'], properties: { setting: stored } }) }
    if (method === 'put') {
      const secret = { type: 'string', maxLength: 512, writeOnly: true }
      operation.requestBody = { required: true, content: json({ type: 'object', additionalProperties: false, properties: {
        settings, secrets: { type: 'object', additionalProperties: false, properties: { apiKey: secret, minimaxApiKey: secret } },
      } }) }
      operation.responses[400] = { description: 'Invalid model settings' }
    }
    operation.responses[403] = { description: 'Profile access denied or super administrator privileges required' }
    operation.responses[503] = { description: 'Profile realtime settings are unavailable' }
    return
  }

  if (path === '/api/studio/models/meeting-transcription') {
    delete operation.responses[404]
    operation.responses[200] = {
      description: 'Effective meeting transcription settings and provider credential availability',
      content: json({ type: 'object', required: ['setting'], properties: { setting: {
        type: 'object', required: ['asrProvider', 'asrModel', 'dashscopeKeyConfigured'], properties: {
          asrProvider: { type: 'string', enum: ['dashscope', 'minimax'] }, asrModel: { type: 'string' },
          paraformerModel: { type: 'string' }, paraformerWsUrl: { type: 'string', format: 'uri' },
          paraformerLanguageHints: { type: 'string' }, saved: { type: 'boolean' },
          dashscopeKeyConfigured: { type: 'boolean' },
          minimaxKeyConfigured: { type: 'boolean' }, minimaxAsrModel: { type: 'string' }, minimaxBaseUrl: { type: 'string' },
          ossBucket: { type: 'string' }, ossEndpoint: { type: 'string' }, ossPathPrefix: { type: 'string' },
          ossConfigured: { type: 'boolean' }, ossAccessKeyIdConfigured: { type: 'boolean' }, ossAccessKeySecretConfigured: { type: 'boolean' },
        },
      } } }),
    }
    if (method === 'put') {
      const setting = operation.responses[200].content['application/json'].schema.properties.setting
      const { asrProvider, asrModel, paraformerModel, paraformerWsUrl, paraformerLanguageHints,
        minimaxAsrModel, minimaxBaseUrl, ossBucket, ossEndpoint, ossPathPrefix } = setting.properties
      const secret = { type: 'string', writeOnly: true, maxLength: 512 }
      operation.requestBody = {
        required: true,
        content: json({ type: 'object', additionalProperties: false, properties: {
          asrProvider, asrModel, paraformerModel, paraformerWsUrl, paraformerLanguageHints,
          minimaxAsrModel, minimaxBaseUrl, ossBucket, ossEndpoint, ossPathPrefix,
          dashscopeApiKey: secret, minimaxApiKey: secret, ossAccessKeyId: secret, ossAccessKeySecret: secret,
          migrateLegacy: { type: 'boolean' },
        } }),
      }
      operation.responses[400] = { description: 'Invalid setting or provider configuration' }
      operation.responses[403] = { description: 'Super administrator and Profile access required' }
    }
    operation.responses[503] = { description: 'Meeting transcription settings are unavailable' }
    return
  }

  const engine = { type: 'string', enum: ['qwen', 'minimax'] }
  const idPattern = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' }
  const duration = { type: 'number', minimum: 0 }
  const integer = { type: 'integer' }
  const strings = { type: 'array', items: { type: 'string' } }
  const audio = Object.fromEntries(['audio/wav', 'audio/webm', 'audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/ogg',
    'application/octet-stream'].map(type => [type, { schema: { type: 'string', format: 'binary' } }]))
  if (path === '/api/studio/meeting-asr/transcribe/file') {
    operation.parameters.push({ name: 'engine', in: 'query', required: true, schema: engine },
      { name: 'diarize', in: 'query', schema: { type: 'boolean', default: false } },
      { name: 'speakerCount', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 100 } },
      { name: 'language', in: 'query', schema: { type: 'string' } }, { name: 'sessionId', in: 'query', schema: idPattern })
    operation.requestBody = { required: true, description: 'Raw recording, up to 24 MiB', content: audio }
    operation.responses[200] = { description: 'Asynchronous file transcription job created', content: json({
      type: 'object', required: ['job_id', 'status'], properties: { job_id: { type: 'string', format: 'uuid' }, status: { type: 'string', enum: ['pending'] } },
    }) }
    operation.responses[413] = { description: 'Recording exceeds the upload limit' }
    operation.responses[415] = { description: 'Unsupported recording format' }
    operation.responses[429] = { description: 'Transcription concurrency limit' }
    operation.responses[503] = { description: 'The selected provider is unavailable' }
    return
  }

  if (path === '/api/studio/meeting-asr/transcribe/status/:jobId') {
    operation.parameters.push({ name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } })
    const sentence = { type: 'object', properties: { text: { type: 'string' }, begin_ms: duration, end_ms: duration,
      speaker_id: integer, sentence_id: integer } }
    operation.responses[200] = { description: 'File transcription job in the authenticated account and Profile', content: json({
      type: 'object', properties: { job_id: { type: 'string', format: 'uuid' }, engine,
        status: { type: 'string', enum: ['pending', 'running', 'done', 'error'] }, progress: { type: 'number', minimum: 0, maximum: 1 },
        message: { type: 'string' }, diarize: { type: 'boolean' }, error: { type: 'string', nullable: true },
        result: { type: 'object', nullable: true, properties: { engine, diarize: { type: 'boolean' }, duration_sec: duration,
          sample_rate: integer, sentences: { type: 'array', items: sentence }, speakers: { type: 'array', items: integer },
          text: { type: 'string' }, warnings: strings } } },
    }) }
    operation.responses[404] = { description: 'No such job in the account and Profile' }
    return
  }

  const assistPrefix = '/api/studio/meeting-asr/assist/'
  if (path.startsWith(assistPrefix)) {
    const action = path.slice(assistPrefix.length)
    const sessionId = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' }
    const speechContext = { oneOf: [{ type: 'object' }, { type: 'string' }] }
    const properties = { sessionId }
    const required = ['sessionId']
    if (action === 'start') Object.assign(properties, {
      sceneTemplate: { type: 'string', default: 'general', enum: ['general', 'speech', 'business', 'legal', 'medical', 'interview'] },
      profile: { ...profile, description: 'Authorized text model Profile, separate from the room Profile' },
      agentType: { type: 'string', enum: ['ekko', 'hermes'] },
      provider: { type: 'string', description: 'Text model provider. Supply model with this field.' },
      model: { type: 'string' }, speechContext,
    })
    if (action === 'sentence') {
      Object.assign(properties, { text: { type: 'string' }, speaker: { type: 'string' }, timestamp: { oneOf: [integer, { type: 'string' }] } })
      required.push('text')
    }
    if (action === 'context' || action === 'analyze') Object.assign(properties, { speechContext })
    if (action === 'context') required.push('speechContext')
    operation.requestBody = { required: true, content: json({ type: 'object', properties, required }) }
    const output = { status: { type: 'string', enum: [action === 'start' ? 'started' : 'ok'] } }
    if (action === 'start') Object.assign(output, { sessionId, profile, sceneTemplate: { type: 'string' } })
    operation.responses[200] = { description: 'Accepted. Live results arrive on the /meeting-assist Socket.IO namespace.',
      content: json({ type: 'object', properties: output, required: Object.keys(output) }) }
    operation.responses[429] = { description: 'Room or caption queue limit reached' }
    if (action === 'start') operation.parameters.push({ name: 'X-Keli-Device', in: 'header', schema: { type: 'string', enum: ['h618'] } })
    return
  }

  if (path === '/api/studio/meeting-asr/report/stream') {
    operation.requestBody = { required: true, content: json({ type: 'object', required: ['sessionId'], properties: {
      sessionId: idPattern, profile, transcript: { type: 'string', description: 'Optional browser caption snapshot with original sentence indexes' },
    } }) }
    operation.responses[200] = { description: 'Validated Markdown citations in data frames ending with [DONE], or a terminal error frame',
      content: { 'text/event-stream': { schema: { type: 'string' } } } }
    operation.responses[404] = { description: 'No transcript is available to this account and Profile' }
    operation.responses[413] = { description: 'Transcript exceeds the report limit' }
    return
  }

  if (path === '/api/studio/meeting-asr/device-consent') {
    const properties = { provider: { type: 'string', enum: ['dashscope', 'minimax'] }, granted: { type: 'boolean' } }
    const required = ['provider', 'granted']
    if (method === 'put') {
      operation.requestBody = { required: true, content: json({ type: 'object', required, properties }) }
    }
    delete operation.responses[404]
    operation.responses[200] = {
      description: 'Consent for the authenticated account and Profile. Defaults to DashScope with consent denied.',
      content: json({ type: 'object', required: ['profile', ...required], properties: { profile, ...properties } }),
    }
    return
  }

  if (path === '/api/studio/meeting-storage') {
    delete operation.responses[404]
    operation.parameters.push({ name: 'view', in: 'query', schema: { type: 'string', enum: ['summary'] },
      description: 'Include identity-scoped titles, sources and creation times for the archive list.' })
    operation.responses[200] = {
      description: 'Meeting IDs in the account and Profile, most recently updated first',
      content: json({ type: 'object', required: ['meetings'], properties: {
        meetings: { type: 'array', items: { type: 'string' } },
        details: { type: 'array', items: { type: 'object', properties: {
          id: idPattern, title: { type: 'string', nullable: true }, source: { type: 'string', enum: ['h618', 'browser'] }, createdAt: duration,
        } } },
      } }),
    }
    return
  }

  const id = idPattern
  const metadata = { type: 'object', properties: { id }, additionalProperties: true }
  operation.parameters.push({ name: 'meetingId', in: 'path', required: true, schema: id })
  operation.responses[400] = { description: 'Invalid meeting ID or metadata' }
  const deviceHeader = { name: 'X-Keli-Device', in: 'header', schema: { type: 'string', enum: ['h618'] } }
  const success = { type: 'object', required: ['success'], properties: { success: { type: 'boolean', enum: [true] } } }
  const webm = { 'audio/webm': { schema: { type: 'string', format: 'binary' } } }

  if (path.endsWith('/json')) {
    operation.responses[200] = { description: 'Persisted report matching the current transcript', content: json({
      type: 'object', properties: { markdown: { type: 'string' }, method: { type: 'string', enum: ['selected', 'extractive'] },
        transcriptSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }, references: { type: 'array', items: { type: 'object',
          properties: { index: integer, startMs: { type: 'integer', nullable: true } } } } },
    }) }
    operation.responses[404] = { description: 'No current report in the account and Profile' }
    return
  }

  if (path.endsWith('/transcript')) {
    const number = { type: 'number', minimum: 0 }
    const sentences = { type: 'array', items: { type: 'object', required: ['text', 'timestamp'], properties: {
      text: { type: 'string' }, timestamp: number, startTime: number, endTime: number,
    } } }
    operation.responses[404] = { description: 'No published meeting in this account and Profile' }
    if (method === 'get') {
      operation.responses[200] = { description: 'Saved transcript', content: json({
        type: 'object', required: ['sentences'], properties: { sentences },
      }) }
    } else {
      operation.parameters.push(deviceHeader)
      operation.requestBody = { required: true, content: json(sentences) }
      operation.responses[200] = { description: 'Transcript saved or staged for an H618 archive', content: json(success) }
      operation.responses[409] = { description: 'Stage H618 metadata before uploading the transcript' }
    }
    return
  }

  if (path.endsWith('/device-recording')) {
    operation.parameters.push({ ...deviceHeader, required: true },
      { name: 'X-Keli-Idempotency-Key', in: 'header', required: true, schema: id })
    operation.requestBody = { required: true, description: 'Complete WebM recording up to 24 MiB', content: webm }
    const properties = { status: { type: 'string', enum: ['ok'] }, meetingId: id,
      bytes: { type: 'integer' }, sha256: { type: 'string' }, reused: { type: 'boolean' } }
    operation.responses[200] = { description: 'Committed recording receipt', content: json({
      type: 'object', required: Object.keys(properties), properties,
    }) }
    operation.responses[409] = { description: 'Missing staged metadata or transcript, or a conflicting idempotency key' }
    operation.responses[413] = { description: 'Recording exceeds the upload limit' }
    operation.responses[415] = { description: 'Unsupported or incomplete WebM recording' }
    return
  }

  if (path.endsWith('/audio')) {
    if (method === 'post') {
      operation.requestBody = { required: true, description: 'Raw browser recording, up to 24 MiB', content: audio }
      operation.responses[200] = { description: 'Browser recording stored with the current meeting', content: json(success) }
      operation.responses[404] = { description: 'No meeting in the account and Profile' }
      operation.responses[409] = { description: 'Use the staged H618 recording upload for this meeting' }
      operation.responses[413] = { description: 'Recording exceeds the upload limit' }
      operation.responses[415] = { description: 'Unsupported recording format' }
      return
    }
    operation.parameters.push({ name: 'Range', in: 'header', schema: { type: 'string' }, description: 'Optional single-byte range' })
    operation.responses[200] = { description: 'Published recording', content: audio }
    operation.responses[206] = { description: 'Requested portion of the published recording', content: audio }
    operation.responses[404] = { description: 'No published recording in this account and Profile' }
    operation.responses[416] = { description: 'Range is outside the recording' }
    return
  }

  if (method === 'get') {
    operation.responses[404] = { description: 'No meeting with this ID in the account and Profile' }
    operation.responses[200] = {
      description: 'Meeting metadata for the account and Profile',
      content: json({ ...metadata, required: ['id'] }),
    }
    return
  }
  if (method === 'put') {
    operation.parameters.push(deviceHeader)
    operation.requestBody = {
      required: true,
      description: 'If supplied, the metadata ID must match the path ID. H618 metadata is staged until audio and transcript are committed.',
      content: json(metadata),
    }
    operation.responses[413] = { description: 'Meeting metadata exceeds the JSON body limit' }
    operation.responses[409] = { description: 'Meeting ID conflicts with an existing or staged meeting' }
  }
  operation.responses[200] = {
    description: method === 'put' ? 'Meeting metadata saved' : 'Meeting metadata is absent from the account and Profile',
    content: json(success),
  }
}

function describeSpeechOperation(operation, path, method) {
  operation.parameters = [...path.matchAll(/:([A-Za-z]+)/g)].map(([, name]) => ({
    name, in: 'path', required: true, schema: { type: 'string' },
  }))
  const errors = {
    400: 'Invalid recording or setting',
    403: 'Profile or role permission denied',
    404: 'Session, profile or setting unavailable',
    409: 'Conflicting session state or missing profile configuration',
    413: 'Recording exceeds the applicable limit',
    415: 'Unsupported audio format',
    429: 'Speech concurrency or upstream rate limit',
    502: 'Speech provider failure',
    503: 'Model or speech provider unavailable',
    504: 'Speech request timeout',
  }
  const addErrors = statuses => statuses.forEach(status => {
    operation.responses[status] = { description: errors[status] }
  })
  if (path === '/api/studio/mcu/audio/:file') {
    operation.responses = {
      200: {
        description: 'Bundled 24 kHz PCM prompt or transient WAV for a live MCU playback segment',
        content: {
          'audio/x-pcm': { schema: { type: 'string', format: 'binary' } },
          'audio/wav': { schema: { type: 'string', format: 'binary' } },
        },
      },
      404: { description: 'Unknown prompt' },
    }
    return
  }
  if (path.endsWith('/profile-status/missing-audio')) {
    operation.responses[204] = { description: 'The profile has a usable STT provider' }
    operation.responses[302] = {
      description: 'The profile needs an STT provider',
      headers: { Location: { schema: { type: 'string' }, description: 'Bundled MCU prompt URL' } },
    }
    delete operation.responses[200]
  }
  addErrors([400, 403])
  if (path === '/api/studio/mcu/voice-turn') {
    const headers = ['X-Hermes-MCU-Interaction-Id', 'X-Hermes-MCU-Device-Id', 'X-Hermes-MCU-Speech-Enabled', 'X-Hermes-MCU-Agent-Runtime']
    operation.parameters.push(...headers.map(name => ({ name, in: 'header', schema: { type: 'string' } })))
    operation.requestBody = {
      required: true,
      content: Object.fromEntries(['audio/wav', 'audio/pcm', 'audio/x-pcm'].map(type => [
        type, { schema: { type: 'string', format: 'binary' } },
      ])),
    }
    operation.responses[200] = { description: 'Turn accepted for socket delivery or profile configuration prompt' }
    addErrors([409, 413, 415, 429, 504])
  }
  if (path.endsWith('/transcribe') || path.endsWith('/transcriptions')) {
    const proxy = path.endsWith('/transcriptions')
    const file = proxy ? 'file' : 'audio'
    const properties = {
      [file]: { type: 'string', format: 'binary', description: 'Recording up to 24 MiB' },
      language: { type: 'string' },
      prompt: { type: 'string' },
      ...(proxy ? { response_format: { type: 'string', enum: ['json', 'text'], default: 'json' } }
        : { provider: { type: 'string', enum: ['local', 'openai', 'custom', 'doubao', 'groq', 'mistral', 'xai', 'elevenlabs', 'deepinfra'] } }),
    }
    operation.requestBody = {
      required: true,
      content: {
        'multipart/form-data': { schema: { type: 'object', required: proxy ? [file] : [file, 'provider'], properties } },
      },
    }
    operation.responses[200] = {
      description: 'Transcript, possibly empty',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: proxy ? ['text'] : ['text', 'provider', 'model', 'durationMs'],
            properties: {
              text: { type: 'string' },
              ...(proxy ? {} : {
                provider: { type: 'string' }, model: { type: 'string' },
                language: { type: 'string' }, durationMs: { type: 'integer' },
              }),
            },
          },
        },
        ...(proxy ? { 'text/plain': { schema: { type: 'string' } } } : {}),
      },
    }
    addErrors([409, 413, 415, 429, 502, 503, 504])
    if (proxy) addErrors([404])
  }
  if (path.includes('/local-stream')) {
    addErrors([404, 409, 429, 503, 504])
    if (path.endsWith('/chunk')) {
      operation.parameters.push({
        name: 'X-Audio-Sequence', in: 'header', required: false, schema: { type: 'integer', minimum: 0, maximum: 299 },
        description: 'Frame index starting at zero. When present, use it on every chunk in the session.',
      })
      const schema = { type: 'string', format: 'binary', description: '16 kHz mono signed 16-bit PCM, at most three seconds' }
      operation.requestBody = { required: true, content: { 'audio/wav': { schema }, 'audio/pcm': { schema } } }
      addErrors([413, 415])
    }
    if (method === 'POST') {
      const includesText = path.endsWith('/chunk') || path.endsWith('/finish')
      operation.responses[200].content = {
        'application/json': {
          schema: {
            type: 'object', required: includesText ? ['sessionId', 'text', 'model', 'durationMs'] : ['sessionId'],
            properties: {
              sessionId: { type: 'string', format: 'uuid' },
              ...(includesText ? {
                text: { type: 'string' }, model: { type: 'string' }, durationMs: { type: 'integer' },
              } : {}),
            },
          },
        },
      }
    }
  }
}

function generateOperationIdFromPath(path, method) {
  const parts = path.split('/').filter(Boolean)
  const lastPart = parts[parts.length - 1]

  if (lastPart && !lastPart.includes(':') && !lastPart.includes('*')) {
    const actionMap = {
      get: 'get',
      post: 'create',
      put: 'update',
      patch: 'patch',
      delete: 'delete',
    }
    return `${actionMap[method]}${lastPart.charAt(0).toUpperCase() + lastPart.slice(1)}`
  }

  const parentPart = parts[parts.length - 2]
  if (parentPart) {
    return `${method}${parentPart.charAt(0).toUpperCase() + parentPart.slice(1)}`
  }

  return method
}

function extractJsDocDescription(content) {
  const jsDocRegex = /\/\*\*[\s\S]*?\*\//
  const match = content.match(jsDocRegex)
  if (match) {
    const jsDoc = match[0]
    // Extract description text
    const description = jsDoc
      .replace(/\/\*\*|\*\//g, '')
      .split('\n')
      .map(line => line.replace(/^\s*\*\s?/, '').trim())
      .filter(line => line && !line.startsWith('@'))
      .join('\n')
    return description || null
  }
  return null
}

function generateSummary(path, method, controllerMethod) {
  const parts = path.split('/').filter(Boolean)
  const resource = parts[parts.length - 1] || 'root'

  // Use controller method name to generate better summary
  const methodMap = {
    list: 'List',
    get: 'Get',
    create: 'Create',
    update: 'Update',
    remove: 'Delete',
    delete: 'Delete',
    rename: 'Rename',
    pause: 'Pause',
    resume: 'Resume',
    run: 'Run',
    search: 'Search',
    add: 'Add',
  }

  const action = methodMap[controllerMethod] || {
    get: 'Get',
    post: 'Create',
    put: 'Update',
    patch: 'Update',
    delete: 'Delete',
  }[method]

  if (resource.includes('{')) {
    const paramName = resource.match(/\{([^}]+)\}/)?.[1] || 'id'
    const parentResource = parts[parts.length - 2] || 'resource'
    return `${action} ${parentResource} by ${paramName}`
  }

  return `${action} ${resource}`
}

function generateResponses(path, method) {
  const responses = {
    '200': {
      description: 'Success',
    },
    '401': {
      $ref: '#/components/responses/Unauthorized',
    },
  }

  if (method === 'get' && path.includes('/')) {
    responses['404'] = { description: 'Not found' }
  }

  if (method === 'post' || method === 'put' || method === 'patch') {
    responses['400'] = { $ref: '#/components/responses/BadRequest' }
  }

  if (path === '/api/hermes/update' && method === 'post') {
    responses['409'] = {
      description: 'Image-managed installation requires a container image replacement',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['success', 'message'],
            properties: { success: { type: 'boolean', enum: [false] }, message: { type: 'string' } },
          },
        },
      },
    }
  }

  return responses
}

// Add standard responses
openapi.components.responses = {
  Unauthorized: {
    description: 'Unauthorized - Invalid or missing authentication token',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            error: { type: 'string', example: 'Unauthorized' },
          },
        },
      },
    },
  },
  BadRequest: {
    description: 'Bad Request - Invalid parameters',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            error: { type: 'string', example: 'Invalid request' },
          },
        },
      },
    },
  },
  NotFound: {
    description: 'Resource not found',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            error: { type: 'string', example: 'Not found' },
          },
        },
      },
    },
  },
}

// Add proxy endpoints that forward to upstream Hermes API
openapi.paths['/api/hermes/{*any}'] = {
  'get': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermes',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'post': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermesPost',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'put': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermesPut',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'delete': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermesDelete',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
}

openapi.paths['/v1/{*any}'] = {
  'get': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes v1 API',
    description: 'Forwards /v1/* requests to upstream Hermes gateway. Supports all upstream v1 endpoints.',
    operationId: 'proxyV1',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'post': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes v1 API',
    description: 'Forwards /v1/* requests to upstream Hermes gateway. Supports all upstream v1 endpoints.',
    operationId: 'proxyV1Post',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
}

// Add Proxy tag
if (!openapi.tags.find(t => t.name === 'Proxy')) {
  openapi.tags.push({ name: 'Proxy', description: 'Gateway proxy to upstream Hermes API' })
}

// Add WebSocket terminal endpoint
openapi.paths['/api/hermes/terminal'] = {
  'get': {
    tags: ['Terminal'],
    summary: 'WebSocket terminal connection',
    description: 'Establish a WebSocket connection for interactive terminal access. Uses the `ws` or `wss` protocol with `?token=` for authentication.',
    operationId: 'terminalWebSocket',
    responses: {
      '101': { description: 'Switching Protocols - WebSocket connection established' },
      '401': { $ref: '#/components/responses/Unauthorized' },
    },
  },
}

// Add Chat streaming endpoint
openapi.paths['/api/hermes/v1/runs/{runId}/events'] = {
  'get': {
    tags: ['Chat'],
    summary: 'Server-Sent Events for chat streaming',
    description: 'Stream chat events using Server-Sent Events (SSE). Authentication via `?token=` query parameter.',
    operationId: 'chatStreamEvents',
    parameters: [
      {
        name: 'runId',
        in: 'path',
        required: true,
        description: 'Chat run ID',
        schema: { type: 'string' },
      },
      {
        name: 'token',
        in: 'query',
        required: true,
        description: 'Authentication token',
        schema: { type: 'string' },
      },
    ],
    responses: {
      '200': {
        description: 'SSE stream established',
        content: {
          'text/event-stream': {
            schema: {
              type: 'object',
              properties: {
                event: { type: 'string', enum: ['run.created', 'run.queued', 'run.started', 'run.streaming', 'run.completed', 'run.failed'] },
                data: { type: 'object' },
              },
            },
          },
        },
      },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '404': { description: 'Run not found' },
    },
  },
}

// Add Terminal tag
if (!openapi.tags.find(t => t.name === 'Terminal')) {
  openapi.tags.push({ name: 'Terminal', description: 'WebSocket terminal access' })
}

// Run scanner
console.log('Scanning routes...')
openapi.paths = scanRoutes()
for (const [legacy, operations] of Object.entries(openapi.paths)) {
  const canonical = canonicalPathForLegacy(legacy)
  if (!canonical || openapi.paths[canonical]) continue
  openapi.paths[canonical] = Object.fromEntries(Object.entries(operations).map(([method, operation]) => [method, {
    ...operation,
    operationId: `studio_${operation.operationId}`,
  }]))
}

for (const { legacy, canonical } of realtimeLegacyPaths) {
  if (!openapi.paths[canonical]) continue
  openapi.paths[legacy] = Object.fromEntries(Object.entries(openapi.paths[canonical]).map(([method, operation]) => [method, {
    ...operation, deprecated: true, operationId: `legacy_${operation.operationId}`,
  }]))
}

// Collect all tags
const tagSet = new Set()
Object.values(openapi.paths).forEach(pathItem => {
  Object.values(pathItem).forEach(operation => {
    operation.tags?.forEach(tag => tagSet.add(tag))
  })
})

openapi.tags = Array.from(tagSet).map(tag => {
  const tagInfo = Object.values(tagMappings).find(t => t.name === tag)
  return {
    name: tag,
    description: tagInfo?.description || '',
  }
})

// Sort paths
const sortedPaths = {}
Object.keys(openapi.paths).sort().forEach(key => {
  sortedPaths[key] = openapi.paths[key]
})
openapi.paths = sortedPaths

// Add special endpoints after sorting
// Add proxy endpoints that forward to upstream Hermes API
openapi.paths['/api/hermes/{*any}'] = {
  'get': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermes',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'post': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermesPost',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'put': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermesPut',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'delete': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes API',
    description: 'Forwards unmatched /api/hermes/* requests to upstream Hermes gateway. Supports all upstream endpoints.',
    operationId: 'proxyHermesDelete',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
}

openapi.paths['/v1/{*any}'] = {
  'get': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes v1 API',
    description: 'Forwards /v1/* requests to upstream Hermes gateway. Supports all upstream v1 endpoints.',
    operationId: 'proxyV1',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
  'post': {
    tags: ['Proxy'],
    summary: 'Proxy to upstream Hermes v1 API',
    description: 'Forwards /v1/* requests to upstream Hermes gateway. Supports all upstream v1 endpoints.',
    operationId: 'proxyV1Post',
    responses: {
      '200': { description: 'Proxied response from upstream' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '502': { description: 'Proxy failure' },
    },
  },
}

// Add WebSocket terminal endpoint
openapi.paths['/api/hermes/terminal'] = {
  'get': {
    tags: ['Terminal'],
    summary: 'WebSocket terminal connection',
    description: 'Establish a WebSocket connection for interactive terminal access. Uses the `ws` or `wss` protocol with `?token=` for authentication.',
    operationId: 'terminalWebSocket',
    responses: {
      '101': { description: 'Switching Protocols - WebSocket connection established' },
      '401': { $ref: '#/components/responses/Unauthorized' },
    },
  },
}

// Add Chat streaming endpoint
openapi.paths['/api/hermes/v1/runs/{runId}/events'] = {
  'get': {
    tags: ['Chat'],
    summary: 'Server-Sent Events for chat streaming',
    description: 'Stream chat events using Server-Sent Events (SSE). Authentication via `?token=` query parameter.',
    operationId: 'chatStreamEvents',
    parameters: [
      {
        name: 'runId',
        in: 'path',
        required: true,
        description: 'Chat run ID',
        schema: { type: 'string' },
      },
      {
        name: 'token',
        in: 'query',
        required: true,
        description: 'Authentication token',
        schema: { type: 'string' },
      },
    ],
    responses: {
      '200': {
        description: 'SSE stream established',
        content: {
          'text/event-stream': {
            schema: {
              type: 'object',
              properties: {
                event: { type: 'string', enum: ['run.created', 'run.queued', 'run.started', 'run.streaming', 'run.completed', 'run.failed'] },
                data: { type: 'object' },
              },
            },
          },
        },
      },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '404': { description: 'Run not found' },
    },
  },
}

// Add Proxy and Terminal tags
if (!openapi.tags.find(t => t.name === 'Proxy')) {
  openapi.tags.push({ name: 'Proxy', description: 'Gateway proxy to upstream Hermes API' })
}
if (!openapi.tags.find(t => t.name === 'Terminal')) {
  openapi.tags.push({ name: 'Terminal', description: 'WebSocket terminal access' })
}

// Write output
const outputPath = join(rootDir, 'docs/openapi.json')
writeFileSync(outputPath, JSON.stringify(openapi, null, 2))

console.log(`✓ Generated OpenAPI spec: ${outputPath}`)
console.log(`  ${Object.keys(openapi.paths).length} endpoints`)
console.log(`  ${openapi.tags.length} tags`)
