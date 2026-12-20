import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { BotSource, HomeChatTarget, HomeMessageResult, JobSnapshot, ProgressSnapshot, SourceRefreshResult } from './model'
import './protocol'
import { buildSnapshot } from './snapshot-builder'
import { emptySnapshot } from './empty-snapshot'

function resolveOrcaExecutable(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const bundled = join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
    if (existsSync(bundled)) return bundled
  }
  if (process.platform === 'linux') return 'orca-ide'
  return process.platform === 'win32' ? 'orca.exe' : 'orca'
}

const ORCA_EXE = resolveOrcaExecutable()
export const DISCOVERY_ARGS = Object.freeze(['bot', 'list', '--json'])
export const ENVIRONMENT_ARGS = Object.freeze(['environment', 'list', '--json'])
const MAX_DISCOVERED_BOTS = 100
export const MAX_SELECTED_SOURCES = MAX_DISCOVERED_BOTS
const MAX_DISCOVERED_ENVIRONMENTS = 100
const MAX_DISCOVERED_CHATS = 500
const REFRESH_BATCH_SIZE = 4
const MAX_TEXT = 512
export const WINDOWS_CREATE_PROCESS_COMMAND_LINE_LIMIT = 32_767
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const UNKNOWN_SEND_CODES = new Set(['runtime_timeout', 'runtime_unavailable', 'operation_unknown'])

export type FixedRunner = (args: readonly string[], signal: AbortSignal) => Promise<unknown>
export type FixedSendRunner = (args: readonly string[], signal: AbortSignal) => Promise<unknown>
type LooseObject = Record<string, unknown>

export class FixedSendError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly requestId: string | null = null
  ) {
    super(message)
  }
}

function record(value: unknown, label: string): LooseObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} is not an object`)
  return value as LooseObject
}

function boundedText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT) throw new Error(`${label} is invalid`)
  return value
}

function shortLabel(name: string): string {
  const first = name.split(/\s+[\u2014-]\s+/u)[0]?.trim()
  return first && first.length <= 80 ? first : 'Bot'
}

export function discoverSources(botPayloadInput: unknown, environmentPayloadInput: unknown): BotSource[] {
  const payload = record(botPayloadInput, 'bot list payload')
  const environmentPayload = record(environmentPayloadInput, 'environment list payload')
  if (payload.ok !== true || environmentPayload.ok !== true) throw new Error('Orca source discovery returned ok=false')
  const result = record(payload.result, 'bot list result')
  const meta = record(payload._meta, 'bot list metadata')
  const localRuntimeId = boundedText(meta.runtimeId, 'bot list metadata.runtimeId')
  const environmentResult = record(environmentPayload.result, 'environment list result')
  if (!Array.isArray(result.bots) || result.bots.length > MAX_DISCOVERED_BOTS) {
    throw new Error('Orca bot discovery exceeded its bounded response limit')
  }
  if (!Array.isArray(environmentResult.environments) || environmentResult.environments.length > MAX_DISCOVERED_ENVIRONMENTS) {
    throw new Error('Orca environment discovery exceeded its bounded response limit')
  }

  const environmentByName = new Map<string, { id: string; runtimeId: string }>()
  for (const [index, entry] of environmentResult.environments.entries()) {
    const environment = record(entry, `environment[${index}]`)
    environmentByName.set(boundedText(environment.name, 'environment.name'), {
      id: boundedText(environment.id, 'environment.id'),
      runtimeId: boundedText(environment.runtimeId, 'environment.runtimeId')
    })
  }

  const raw = result.bots.flatMap((entry, index): BotSource[] => {
    const bot = record(entry, `bot[${index}]`)
    if (bot.paused === true) return []
    const name = boundedText(bot.name, 'bot.name')
    const id = boundedText(bot.id, 'bot.id')
    if (bot.server === null || bot.server === undefined) {
      return [{
        key: `${localRuntimeId}::${id}`,
        botId: id,
        botName: name,
        label: shortLabel(name),
        runtimeId: localRuntimeId,
        selector: 'local',
        environment: 'Local'
      }]
    }
    const server = record(bot.server, 'bot.server')
    const environmentName = boundedText(server.name, 'bot.server.name')
    const environment = environmentByName.get(environmentName)
    if (!environment) return []
    return [{
      key: `${environment.runtimeId}::${id}`,
      botId: id,
      botName: name,
      label: shortLabel(name),
      runtimeId: environment.runtimeId,
      selector: environment.id,
      environment: environmentName
    }]
  })

  const seen = new Set<string>()
  const labelCounts = new Map<string, number>()
  for (const source of raw) labelCounts.set(source.label, (labelCounts.get(source.label) ?? 0) + 1)
  return raw
    .filter((source) => {
      if (seen.has(source.key)) return false
      seen.add(source.key)
      return true
    })
    .map((source) =>
      labelCounts.get(source.label) === 1 ? source : { ...source, label: `${source.label} (${source.environment})` }
    )
    .sort((left, right) => left.label.localeCompare(right.label))
}

export function itemArgs(source: BotSource): readonly string[] {
  return Object.freeze([
    'bot', 'item', 'list', '--environment', source.selector, '--bot', source.botName, '--limit', '100', '--json'
  ])
}

export function closedItemArgs(source: BotSource): readonly string[] {
  return Object.freeze([
    'bot', 'item', 'list', '--environment', source.selector, '--bot', source.botName,
    '--status', 'done,canceled', '--limit', '100', '--json'
  ])
}

export function workArgs(source: BotSource): readonly string[] {
  return Object.freeze(['bot', 'work', 'list', '--environment', source.selector, '--bot', source.botName, '--json'])
}

export function chatArgs(source: BotSource): readonly string[] {
  return Object.freeze(['bot', 'chats', '--environment', source.selector, '--bot', source.botName, '--json'])
}

export function agentShowArgs(source: BotSource, sessionId: string): readonly string[] {
  return Object.freeze(['agent', 'show', `orca_session_id:${sessionId}`, '--environment', source.selector, '--json'])
}

export function agentSendArgs(source: BotSource, sessionId: string, message: string): readonly string[] {
  return Object.freeze([
    'agent', 'send', '--id', `orca_session_id:${sessionId}`, '--text', message,
    '--environment', source.selector, '--json'
  ])
}

function windowsQuotedArgLength(value: string): number {
  if (value.length === 0) return 2
  if (!/[\t "]/u.test(value)) return value.length
  let length = 2
  let backslashes = 0
  for (const character of value) {
    if (character === '\\') {
      backslashes += 1
      continue
    }
    if (character === '"') {
      length += backslashes * 2 + 2
    } else {
      length += backslashes + 1
    }
    backslashes = 0
  }
  return length + backslashes * 2
}

export function windowsCommandLineLength(executable: string, args: readonly string[]): number {
  return [executable, ...args].reduce(
    (length, argument, index) => length + windowsQuotedArgLength(argument) + (index === 0 ? 0 : 1),
    0
  )
}

export function fitsAgentSendTransport(args: readonly string[]): boolean {
  return windowsCommandLineLength(ORCA_EXE, args) + 1 <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_LIMIT
}

export function runFixedReadOnly(args: readonly string[], signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(ORCA_EXE, [...args], {
      encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 2 * 1024 * 1024, signal
    }, (error, stdout) => {
      if (error) return reject(new Error('The fixed read-only Orca command failed.'))
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new Error('The fixed read-only Orca command returned invalid JSON.'))
      }
    })
  })
}

function parseCliError(cause: Error & { code?: string | number; killed?: boolean }, stdout: string, stderr: string): FixedSendError {
  for (const candidate of [stdout, stderr]) {
    try {
      const payload = JSON.parse(candidate) as LooseObject
      const error = record(payload.error, 'CLI error')
      const code = typeof error.code === 'string' ? error.code : 'action_failed'
      const data = error.data && typeof error.data === 'object' && !Array.isArray(error.data)
        ? error.data as LooseObject
        : null
      const requestId = data && typeof data.orchestrationRequestId === 'string'
        ? data.orchestrationRequestId
        : null
      return new FixedSendError('Orca could not confirm whether the Home Chat accepted the message.', code, requestId)
    } catch {
      // Try the other bounded CLI stream.
    }
  }
  if (cause.killed || cause.name === 'AbortError' || cause.code === 'ETIMEDOUT') {
    return new FixedSendError('Orca may have accepted the Home Chat message before the local wait ended.', 'runtime_timeout')
  }
  return new FixedSendError('The fixed Home Chat send failed before Orca returned a receipt.', 'action_failed')
}

export function runFixedAgentSend(args: readonly string[], signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(ORCA_EXE, [...args], {
      encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024, signal
    }, (error, stdout, stderr) => {
      if (error) return reject(parseCliError(error, stdout, stderr))
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new FixedSendError('Orca accepted no parseable Home Chat receipt.', 'invalid_response'))
      }
    })
  })
}

function exactSource(sources: readonly BotSource[], sourceKey: unknown): BotSource {
  const key = boundedText(sourceKey, 'source key')
  const source = sources.find((candidate) => candidate.key === key)
  if (!source) throw new Error('The selected bot/runtime pairing is stale or unavailable.')
  return source
}

function sessionId(value: unknown, label: string): string {
  const id = boundedText(value, label)
  if (!UUID.test(id)) throw new Error(`${label} is invalid`)
  return id
}

export async function resolveHomeTarget(
  source: BotSource,
  signal: AbortSignal,
  runner: FixedRunner = runFixedReadOnly
): Promise<HomeChatTarget> {
  const chatPayload = record(await runner(chatArgs(source), signal), 'bot chats payload')
  if (chatPayload.ok !== true) throw new Error('Orca Home Chat discovery returned ok=false.')
  const chatResult = record(chatPayload.result, 'bot chats result')
  if (!Array.isArray(chatResult.chats) || chatResult.chats.length > MAX_DISCOVERED_CHATS) {
    throw new Error('Orca Home Chat discovery exceeded its bounded response limit.')
  }
  const homes = chatResult.chats.flatMap((entry, index) => {
    const chat = record(entry, `chat[${index}]`)
    if (chat.home !== true || chat.homeOf !== 'owner' || chat.closed !== false) return []
    return [sessionId(chat.id, 'chat.id')]
  })
  if (homes.length !== 1) throw new Error('Orca did not return exactly one open owner Home Chat for this bot.')

  const showPayload = record(await runner(agentShowArgs(source, homes[0]), signal), 'agent show payload')
  if (showPayload.ok !== true) throw new Error('Orca could not verify the Home Chat session.')
  const showResult = record(showPayload.result, 'agent show result')
  if (showResult.kind !== 'chat' || sessionId(showResult.orcaSessionId, 'agent show session') !== homes[0]) {
    throw new Error('The resolved Home Chat is not an addressable chat agent.')
  }
  return { source, sessionId: homes[0], homeOf: 'owner' }
}

function messageInput(input: unknown): { sourceKey: string; message: string; operationId: string } {
  const request = record(input, 'Home Chat request')
  const sourceKey = boundedText(request.sourceKey, 'source key')
  if (
    typeof request.message !== 'string' || request.message.includes('\0') ||
    request.message.trim().length === 0
  ) {
    throw new Error('Message must contain text and cannot contain a null character.')
  }
  const message = request.message
  const operationId = boundedText(request.operationId, 'operation id')
  if (!/^[A-Za-z0-9:_-]{12,128}$/.test(operationId)) throw new Error('Operation id is invalid.')
  return { sourceKey, message, operationId }
}

function acceptedResult(payloadInput: unknown, target: HomeChatTarget): HomeMessageResult {
  const payload = record(payloadInput, 'agent send payload')
  if (payload.ok !== true) throw new FixedSendError('Orca did not accept the Home Chat message.', 'action_failed')
  const result = record(payload.result, 'agent send result')
  const receipt = record(result.receipt, 'agent send receipt')
  const receiptSession = sessionId(receipt.orcaSessionId, 'receipt.orcaSessionId')
  if (result.status !== 'accepted' || receiptSession !== target.sessionId) {
    throw new FixedSendError('Orca returned a receipt for a different or unaccepted destination.', 'invalid_response')
  }
  const requestId = sessionId(receipt.requestId, 'receipt.requestId')
  return {
    status: 'sent', target, requestId,
    message: 'Accepted by the selected owner Home Chat. This does not mean the bot has read it yet.'
  }
}

const homeMessageOperations = new Map<string, Promise<HomeMessageResult>>()

export async function sendHomeMessage(
  input: unknown,
  persistedSelectedSourceKeys: unknown,
  signal: AbortSignal,
  readRunner: FixedRunner = runFixedReadOnly,
  sendRunner: FixedSendRunner = runFixedAgentSend
): Promise<HomeMessageResult> {
  const request = messageInput(input)
  const existing = homeMessageOperations.get(request.operationId)
  if (existing) return existing

  const operation = (async (): Promise<HomeMessageResult> => {
    let target: HomeChatTarget | null = null
    try {
      const sources = discoverSources(
        await readRunner(DISCOVERY_ARGS, signal),
        await readRunner(ENVIRONMENT_ARGS, signal)
      )
      const source = exactSource(sources, request.sourceKey)
      const persistedKeys = persistedSelection(persistedSelectedSourceKeys)
      if (!persistedKeys.includes(source.key) && !persistedKeys.includes(`${source.environment}::${source.botId}`)) {
        throw new Error('The selected bot is no longer included in Settings > Selected sources.')
      }
      target = await resolveHomeTarget(source, signal, readRunner)
      const args = agentSendArgs(source, target.sessionId, request.message)
      if (!fitsAgentSendTransport(args)) {
        throw new Error('Message is too large for the verified Windows Home Chat transport. Shorten it and send again.')
      }
      return acceptedResult(await sendRunner(args, signal), target)
    } catch (error) {
      if (error instanceof FixedSendError && UNKNOWN_SEND_CODES.has(error.code)) {
        return {
          status: 'unknown', target, requestId: error.requestId,
          message: 'Outcome unknown. The message may have been accepted; Task Overview will not retry it automatically.'
        }
      }
      return {
        status: 'error', target, requestId: null,
        message: error instanceof Error ? error.message : 'The Home Chat message was not sent.'
      }
    }
  })()
  if (homeMessageOperations.size >= 256) {
    const oldest = homeMessageOperations.keys().next().value
    if (oldest !== undefined) homeMessageOperations.delete(oldest)
  }
  homeMessageOperations.set(request.operationId, operation)
  return operation
}

function persistedSelection(value: unknown): string[] {
  if (value === null) return []
  if (!Array.isArray(value) || value.length > MAX_SELECTED_SOURCES) {
    throw new Error('Saved Selected sources are invalid.')
  }
  return [...new Set(value.map((entry) => boundedText(entry, 'saved source key')))]
}

function selectedKeys(input: unknown): string[] {
  const request = record(input, 'refresh request')
  if (!Array.isArray(request.sourceKeys) || request.sourceKeys.length > MAX_SELECTED_SOURCES) {
    throw new Error('Select at least one source from authoritative bot discovery.')
  }
  return [...new Set(request.sourceKeys.map((value) => boundedText(value, 'source key')))]
}

function mergeSnapshots(
  successful: readonly ProgressSnapshot[],
  results: readonly SourceRefreshResult[],
  capturedAt: number,
  closedJobs: readonly JobSnapshot[],
  historyWarnings: readonly string[]
): ProgressSnapshot {
  const jobs = successful.flatMap((snapshot) => snapshot.jobs)
  const seen = new Set(jobs.map((job) => job.uid).filter((uid) => uid !== undefined))
  const closedByParent = new Map<string, JobSnapshot[]>()
  for (const job of closedJobs) {
    if (!job.uid || !job.parentItemUid) continue
    const siblings = closedByParent.get(job.parentItemUid) ?? []
    siblings.push(job)
    closedByParent.set(job.parentItemUid, siblings)
  }
  for (const parent of jobs) {
    if (!parent.uid) continue
    for (const child of closedByParent.get(parent.uid) ?? []) {
      if (!child.uid || seen.has(child.uid)) continue
      seen.add(child.uid)
      jobs.push(child)
    }
  }
  jobs.sort((left, right) => right.updatedAt - left.updatedAt)
  const warnings = successful.flatMap((snapshot) =>
    snapshot.warnings.map((warning) => `${snapshot.jobs[0]?.source?.label ?? snapshot.owner}: ${warning}`)
  )
  warnings.push(...historyWarnings)
  for (const result of results) {
    if (result.status === 'error') warnings.push(`${result.source?.label ?? 'Selected source'}: ${result.message}`)
  }
  return {
    mode: 'snapshot', project: 'orca',
    owner: successful.map((snapshot) => snapshot.owner).join(', '),
    environment: successful.map((snapshot) => snapshot.environment).join(', '),
    capturedAt,
    newestItemAt: jobs.length > 0 ? Math.max(...jobs.map((job) => job.updatedAt)) : null,
    staleAfterMinutes: 15,
    jobs,
    relation: successful.reduce((total, snapshot) => ({
      itemDispatchLinks: total.itemDispatchLinks + snapshot.relation.itemDispatchLinks,
      workRecords: total.workRecords + snapshot.relation.workRecords,
      joinedDispatches: total.joinedDispatches + snapshot.relation.joinedDispatches,
      unjoinedDispatches: total.unjoinedDispatches + snapshot.relation.unjoinedDispatches
    }), { itemDispatchLinks: 0, workRecords: 0, joinedDispatches: 0, unjoinedDispatches: 0 }),
    sourceCommands: successful.flatMap((snapshot) => snapshot.sourceCommands),
    warnings,
    sources: results
  }
}

export async function refreshSelected(
  input: unknown,
  signal: AbortSignal,
  runner: FixedRunner = runFixedReadOnly,
  capturedAt = Date.now()
): Promise<ProgressSnapshot> {
  const keys = selectedKeys(input)
  if (keys.length === 0) return emptySnapshot(capturedAt)
  const sources = discoverSources(
    await runner(DISCOVERY_ARGS, signal),
    await runner(ENVIRONMENT_ARGS, signal)
  )
  const byKey = new Map<string, BotSource>()
  for (const source of sources) {
    byKey.set(source.key, source)
    byKey.set(`${source.environment}::${source.botId}`, source)
  }
  const successful: ProgressSnapshot[] = []
  const results: SourceRefreshResult[] = []
  const closedJobs: JobSnapshot[] = []
  const historyWarnings: string[] = []

  async function refreshSource(key: string): Promise<{
    result: SourceRefreshResult
    snapshot?: ProgressSnapshot
    closed?: readonly JobSnapshot[]
    historyWarning?: string
  }> {
    const source = byKey.get(key)
    if (!source) {
      return { result: { source: null, status: 'error', message: 'The selected bot/runtime pairing is no longer available.', itemCount: 0 } }
    }
    try {
      const itemPayload = await runner(itemArgs(source), signal)
      const workPayload = await runner(workArgs(source), signal)
      const snapshot = buildSnapshot(itemPayload, workPayload, capturedAt, source)
      const result: SourceRefreshResult = { source, status: 'ok', message: 'Read-only Item and work data loaded.', itemCount: snapshot.jobs.length }
      try {
        const closedPayload = await runner(closedItemArgs(source), signal)
        const history = buildSnapshot(closedPayload, workPayload, capturedAt, source)
        return { result, snapshot, closed: history.jobs.filter((job) => job.status === 'Done' || job.status === 'Canceled') }
      } catch {
        return { result, snapshot, historyWarning: `${source.label}: Recently closed Items could not be read.` }
      }
    } catch {
      return { result: { source, status: 'error', message: 'The fixed read-only refresh failed; other successful sources remain visible.', itemCount: 0 } }
    }
  }

  for (let start = 0; start < keys.length; start += REFRESH_BATCH_SIZE) {
    signal.throwIfAborted()
    const batch = await Promise.all(keys.slice(start, start + REFRESH_BATCH_SIZE).map(refreshSource))
    for (const { result, snapshot, closed, historyWarning } of batch) {
      results.push(result)
      if (snapshot) successful.push(snapshot)
      if (closed) closedJobs.push(...closed)
      if (historyWarning) historyWarnings.push(historyWarning)
    }
  }
  signal.throwIfAborted()

  if (successful.length === 0) throw new Error('Every selected source refresh failed.')
  return mergeSnapshots(successful, results, capturedAt, closedJobs, historyWarnings)
}

export default function activate(orca: OrcaWorkerApi) {
  orca.panels.handle('overview.sources.list', async (_input, context) => {
    const botPayload = await runFixedReadOnly(DISCOVERY_ARGS, context.signal)
    const environmentPayload = await runFixedReadOnly(ENVIRONMENT_ARGS, context.signal)
    return { sources: discoverSources(botPayload, environmentPayload) }
  })
  orca.panels.handle('overview.snapshot.refresh', async (input, context) => refreshSelected(input, context.signal))
  orca.panels.handle('overview.snapshot.refresh-selected', async (_input, context) => {
    const sourceKeys = persistedSelection(await orca.storage.get('selectedSourceKeys'))
    return refreshSelected({ sourceKeys }, context.signal)
  })
  orca.panels.handle('overview.home-message.send', async (input, context) => {
    const persistedSelectedSourceKeys = await orca.storage.get('selectedSourceKeys')
    return sendHomeMessage(input, persistedSelectedSourceKeys, context.signal)
  })
}
