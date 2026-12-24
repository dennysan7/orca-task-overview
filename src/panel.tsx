import { pairingSourceKey, sourceIndex } from './source-selection'
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  derived,
  Image,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  storage,
  Text,
  Textarea,
  update
} from 'orca'
import type { PanelContext, ReadonlyAtom } from 'orca'
import { AutoRefreshController, systemAutoRefreshClock, type AutoRefreshClock, type RefreshReason } from './auto-refresh'
import { DEFAULT_FONT_SIZE, FONT_SIZE_KEY, fontSizeOptions, isCompactFont } from './appearance'
import { itemSections, type ItemBranch } from './item-hierarchy'
import { statusIconFile } from './status-icons'
import type { ActiveSessionsSnapshot, ActiveWorker, BotSource, JobSnapshot, JobStatus, ProgressSnapshot } from './model'
import './protocol'
import { emptySnapshot } from './empty-snapshot'

type RefreshUi =
  | { state: 'idle'; message: string }
  | { state: 'loading'; message: string }
  | { state: 'success'; message: string }
  | { state: 'error'; message: string }

const HOME_AUTO_REFRESH_INTERVAL_MS = 60_000
const LAST_REFRESH_TICK_MS = 1_000
const DEFAULT_ACTIVE_SESSION_REFRESH_INTERVAL_MINUTES = '2'
const ACTIVE_SESSION_REFRESH_INTERVAL_KEY = 'activeSessionRefreshIntervalMinutes'
const activeSessionRefreshIntervalOptions = [
  { value: 'off', label: 'Off' },
  { value: '1', label: '1 minute' },
  { value: '2', label: '2 minutes' },
  { value: '5', label: '5 minutes' },
  { value: '10', label: '10 minutes' }
] as const
const MAX_DISCOVERED_SOURCES = 100

const activeTab = atom<'home' | 'workers' | 'warnings' | 'settings'>('home')
const expandedItems = atom<readonly string[]>([])
const preferredFontSize = atom<string>(FONT_SIZE_KEY, DEFAULT_FONT_SIZE, { persist: 'storage' })
const typographySize = derived(() => isCompactFont(read(preferredFontSize)) ? 'xs' : 'sm')
const activeSessionRefreshIntervalMinutes = atom<string>(
  ACTIVE_SESSION_REFRESH_INTERVAL_KEY, DEFAULT_ACTIVE_SESSION_REFRESH_INTERVAL_MINUTES, { persist: 'storage' }
)
const selectedSourceKeys = atom<readonly string[]>('selectedSourceKeys', [], { persist: 'storage' })
const activeSessionScope = atom<'settings' | 'all'>('settings')
const savedRefresh = atom<{ sourceKeys: readonly string[]; snapshot: ProgressSnapshot } | null>(
  'lastSuccessfulRefresh', null, { persist: 'plugin' }
)
const matchingRefresh = derived(() => {
  const cached = read(savedRefresh)
  const keys = normalizeSourceKeys(read(selectedSourceKeys))
  if (!cached || cached.sourceKeys.length !== keys.length || !keys.every((key) => cached.sourceKeys.includes(key))) return null
  return cached.snapshot
})
const currentSnapshot = derived(() => read(matchingRefresh) ?? emptySnapshot())
const availableSources = atom<readonly BotSource[]>([])
const activeSessionSourceKeys = derived(() => read(activeSessionScope) === 'settings'
  ? normalizeSourceKeys(read(selectedSourceKeys))
  : normalizeSourceKeys(read(availableSources).map(pairingSourceKey)))
const savedSessionRefresh = atom<{
  scope: 'settings' | 'all'
  sourceKeys: readonly string[]
  snapshot: ActiveSessionsSnapshot
} | null>('lastSuccessfulSessionRefresh', null, { persist: 'plugin' })
const matchingSessionRefresh = derived(() => {
  const cached = read(savedSessionRefresh)
  const scope = read(activeSessionScope)
  const keys = read(activeSessionSourceKeys)
  if (!cached || cached.scope !== scope || cached.sourceKeys.length !== keys.length
    || !keys.every((key) => cached.sourceKeys.includes(key))) return null
  return cached.snapshot
})
const sourcesUi = atom<RefreshUi>({ state: 'idle', message: 'Bot sources have not been discovered yet.' })
const refreshUi = atom<RefreshUi>({
  state: 'idle',
  message: ''
})
const sessionRefreshUi = atom<RefreshUi>({ state: 'idle', message: '' })
const lastRefreshNow = atom<number>(Date.now())
const messageSourceKey = atom<string | null>('homeChatSourceKey', null, { persist: 'storage' })
const messageSources = derived(() => {
  const byKey = sourceIndex(read(availableSources))
  const selected = normalizeSourceKeys(read(selectedSourceKeys)).flatMap((key) => {
    const source = byKey.get(key)
    return source ? [source] : []
  })
  return [...new Map(selected.map((source) => [source.key, source])).values()]
    .sort((left, right) => left.botName.localeCompare(right.botName, 'en', { sensitivity: 'base' })
      || left.label.localeCompare(right.label, 'en') || left.key.localeCompare(right.key, 'en'))
})
const messageDrafts = atom<Record<string, string>>({})
const messageUi = atom<{
  state: 'idle' | 'sending' | 'sent' | 'error' | 'unknown'
  message: string
}>({ state: 'idle', message: '' })
const workspaceOpenUi = atom<{
  workerKey: string | null
  state: 'idle' | 'opening' | 'opened' | 'unavailable' | 'error'
  message: string
}>({ workerKey: null, state: 'idle', message: '' })

let panelVisible: ReadonlyAtom<boolean> | undefined
let panelSignal: AbortSignal | undefined
let panelMounted = false
let homeAutoRefresh: AutoRefreshController | undefined
let sessionAutoRefresh: AutoRefreshController | undefined
let lastRefreshTick: unknown
let messageOperationCounter = 0
let refreshClock: AutoRefreshClock = systemAutoRefreshClock

export function setRefreshClockForTests(clock: AutoRefreshClock | null) {
  refreshClock = clock ?? systemAutoRefreshClock
}

function currentTimeMs(): number {
  return refreshClock.currentTimeMs?.() ?? Date.now()
}

export function formatLastRefresh(capturedAt: number, now = currentTimeMs()): string {
  const elapsedSeconds = Math.max(0, Math.floor((now - capturedAt) / 1_000))
  if (elapsedSeconds < 60) return `${elapsedSeconds}s ago`
  return `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s ago`
}

function syncLastRefreshTick(enabled: boolean) {
  if (!enabled) {
    if (lastRefreshTick !== undefined) refreshClock.clearInterval(lastRefreshTick)
    lastRefreshTick = undefined
    return
  }
  if (lastRefreshTick !== undefined) return
  lastRefreshTick = refreshClock.setInterval(() => {
    set(lastRefreshNow, currentTimeMs())
  }, LAST_REFRESH_TICK_MS)
  queueMicrotask(() => {
    if (lastRefreshTick !== undefined) set(lastRefreshNow, currentTimeMs())
  })
}

function normalizeActiveSessionRefreshInterval(value: unknown): string {
  return typeof value === 'string' && activeSessionRefreshIntervalOptions.some((option) => option.value === value)
    ? value
    : DEFAULT_ACTIVE_SESSION_REFRESH_INTERVAL_MINUTES
}

function activeSessionRefreshIntervalMs(value = read(activeSessionRefreshIntervalMinutes)): number {
  const normalized = normalizeActiveSessionRefreshInterval(value)
  return Number(normalized === 'off' ? DEFAULT_ACTIVE_SESSION_REFRESH_INTERVAL_MINUTES : normalized) * 60_000
}

function normalizeSourceKeys(value: readonly string[]): string[] {
  const valid = value.filter((entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 512)
  const unique = [...new Set(valid)].slice(0, MAX_DISCOVERED_SOURCES)
  return unique
}

function reconcileSources(sources: readonly BotSource[]) {
  const previous = read(availableSources)
  const cached = read(savedRefresh)
  const saved = cached?.snapshot
  const known = [...previous]
  for (const entry of saved?.sources ?? []) if (entry.source) known.push(entry.source)
  for (const job of saved?.jobs ?? []) if (job.source) known.push(job.source)
  const historical = sourceIndex(known)
  const current = sourceIndex(sources)
  const toBinding = (key: string) => {
    const source = historical.get(key) ?? current.get(key)
    return source ? pairingSourceKey(source) : key
  }
  const oldKeys = normalizeSourceKeys(read(selectedSourceKeys))
  const selectedKeys = normalizeSourceKeys(oldKeys.map(toBinding))
  set(availableSources, sources)
  if (selectedKeys.join('\0') !== oldKeys.join('\0')) set(selectedSourceKeys, selectedKeys)

  if (cached) {
    const cachedKeys = normalizeSourceKeys(cached.sourceKeys.map(toBinding))
    if (cachedKeys.join('\0') !== cached.sourceKeys.join('\0')) {
      set(savedRefresh, { sourceKeys: cachedKeys, snapshot: cached.snapshot })
    }
  }

  const target = read(messageSourceKey)
  const targets = read(messageSources)
  if (target === null && targets.length > 0) {
    set(messageSourceKey, pairingSourceKey(targets[0]))
  } else if (target) {
    const binding = toBinding(target)
    if (binding !== target) {
      const drafts = read(messageDrafts)
      if (drafts[target] && !drafts[binding]) set(messageDrafts, { ...drafts, [binding]: drafts[target] })
      set(messageSourceKey, binding)
    }
  }
}

async function loadSources() {
  set(sourcesUi, { state: 'loading', message: 'Reading authorized bot/runtime pairings...' })
  try {
    const response = await plugin.request('overview.sources.list', {}, { timeoutMs: 30_000, signal: panelSignal })
    if (!panelMounted) return
    reconcileSources(response.sources)
    set(sourcesUi, { state: 'success', message: `${response.sources.length} eligible bot sources available.` })
  } catch {
    if (!panelMounted) return
    set(sourcesUi, { state: 'error', message: 'Bot source discovery failed. Existing selections remain saved.' })
  }
}

function StatusIcon({ status }: { status: JobStatus }) {
  return (
    <Box width={12} height={12} shrink={false}>
      <Image src={`assets/status/${statusIconFile[status]}.png`} size="full" alt={status} />
    </Box>
  )
}

async function fetchSnapshot(reason: RefreshReason): Promise<boolean> {
  if (!panelMounted) return false
  const signal = panelSignal
  const label = reason === 'automatic' ? 'Automatic refresh' : 'Refresh'
  const sourceKeys = normalizeSourceKeys(read(selectedSourceKeys))
  if (sourceKeys.length === 0) return true
  set(refreshUi, { state: 'loading', message: `${label} is reading the selected bot Items...` })
  try {
    const next = await plugin.request('overview.snapshot.refresh', { sourceKeys }, { timeoutMs: 60_000, signal })
    if (!panelMounted || signal?.aborted) return false
    const sameSelection = sourceKeys.join('\0') === normalizeSourceKeys(read(selectedSourceKeys)).join('\0')
    const refreshed = (next.sources ?? []).flatMap((entry) => entry.source ? [entry.source] : [])
    if (refreshed.length > 0) {
      const bindings = new Set(refreshed.map(pairingSourceKey))
      const unchanged = read(availableSources).filter((source) => !bindings.has(pairingSourceKey(source)))
      reconcileSources([...unchanged, ...refreshed])
    }
    if (sameSelection) set(savedRefresh, { sourceKeys: normalizeSourceKeys(read(selectedSourceKeys)), snapshot: next })
    set(refreshUi, {
      state: 'success',
      message: `${label} completed at ${new Date(next.capturedAt).toISOString()}.`
    })
    return true
  } catch {
    if (!panelMounted || signal?.aborted) return false
    set(refreshUi, {
      state: 'error',
      message: `${label} failed. The last successful data remains visible; automatic refresh is paused until a successful manual refresh or this view is reopened.`
    })
    return false
  }
}

async function fetchSessions(reason: RefreshReason): Promise<boolean> {
  if (!panelMounted) return false
  const signal = panelSignal
  const label = reason === 'automatic' ? 'Automatic refresh' : 'Refresh'
  const scope = read(activeSessionScope)
  const sourceKeys = read(activeSessionSourceKeys)
  if (sourceKeys.length === 0) return true
  set(sessionRefreshUi, { state: 'loading', message: `${label} is reading active bot and worker sessions...` })
  try {
    const next = await plugin.request('overview.sessions.refresh', { sourceKeys }, { timeoutMs: 60_000, signal })
    if (!panelMounted || signal?.aborted) return false
    const currentKeys = read(activeSessionSourceKeys)
    const sameScope = scope === read(activeSessionScope)
    const sameKeys = sourceKeys.length === currentKeys.length && sourceKeys.every((key) => currentKeys.includes(key))
    if (sameScope && sameKeys) set(savedSessionRefresh, { scope, sourceKeys, snapshot: next })
    set(sessionRefreshUi, { state: 'success', message: `${label} completed at ${new Date(next.capturedAt).toISOString()}.` })
    return true
  } catch {
    if (!panelMounted || signal?.aborted) return false
    set(sessionRefreshUi, {
      state: 'error',
      message: `${label} failed. The last successful active session list remains visible; automatic refresh is paused until a successful manual refresh or this view is reopened.`
    })
    return false
  }
}

async function refreshHomeNow() {
  await homeAutoRefresh?.requestManual()
}

async function refreshSessionsNow() {
  await sessionAutoRefresh?.requestManual()
}

function changeActiveSessionScope(value: string) {
  set(activeSessionScope, value === 'all' ? 'all' : 'settings')
  queueMicrotask(() => { void sessionAutoRefresh?.requestManual() })
}

async function changeActiveSessionRefreshInterval(value: string) {
  const normalized = normalizeActiveSessionRefreshInterval(value)
  if (normalized === 'off') sessionAutoRefresh?.sync(false)
  await storage.set(ACTIVE_SESSION_REFRESH_INTERVAL_KEY, normalized)
  set(activeSessionRefreshIntervalMinutes, normalized)
  if (normalized === 'off') return
  sessionAutoRefresh?.setIntervalMs(activeSessionRefreshIntervalMs(normalized))
}

export function setup(ctx: PanelContext) {
  panelMounted = true
  panelVisible = ctx.visible
  panelSignal = ctx.signal
  set(lastRefreshNow, currentTimeMs())
  homeAutoRefresh = new AutoRefreshController(refreshClock, HOME_AUTO_REFRESH_INTERVAL_MS, fetchSnapshot)
  const storedInterval = read(activeSessionRefreshIntervalMinutes)
  const normalizedInterval = normalizeActiveSessionRefreshInterval(storedInterval)
  if (storedInterval !== normalizedInterval) set(activeSessionRefreshIntervalMinutes, normalizedInterval)
  sessionAutoRefresh = new AutoRefreshController(refreshClock, activeSessionRefreshIntervalMs(normalizedInterval), fetchSessions)
  const normalized = normalizeSourceKeys(read(selectedSourceKeys))
  set(selectedSourceKeys, normalized)
  void loadSources()

  return () => {
    panelMounted = false
    homeAutoRefresh?.dispose()
    sessionAutoRefresh?.dispose()
    syncLastRefreshTick(false)
    homeAutoRefresh = undefined
    sessionAutoRefresh = undefined
    panelVisible = undefined
    panelSignal = undefined
  }
}

function activityLine(job: JobSnapshot): { label: string; text: string } {
  if (job.status === 'In progress') {
    if (job.work?.state.toLowerCase() === 'working') return { label: 'Active work', text: job.work.title }
    return { label: 'In progress', text: 'No matching active work title reported.' }
  }
  if (job.status === 'Waiting') {
    if (job.work?.state.toLowerCase() === 'working') return { label: 'Active work', text: job.work.title }
    return { label: 'Waiting', text: job.activeEvidence }
  }
  if (job.status === 'Needs you') return { label: 'Needs you', text: job.activeEvidence }
  if (job.work?.state.toLowerCase() === 'completed') return { label: 'Last completed', text: job.work.title }
  return { label: 'Activity', text: 'No matching recent activity.' }
}

function decisionDraft(job: JobSnapshot, option: number, label: string): string {
  return `Item #${job.number} — ${job.title}\nAnswer: ${String.fromCharCode(65 + option)}. ${label}`
}

function prepareDecisionDraft(job: JobSnapshot, option: number, label: string) {
  const state = read(messageUi).state
  if (state === 'sending' || state === 'unknown') return
  const sourceKey = job.source?.key
  const source = sourceKey ? read(messageSources).find((candidate) => candidate.key === sourceKey) : undefined
  if (!source) {
    set(messageUi, {
      state: 'error',
      message: 'The Item owner is unavailable in the selected bot/runtime sources. The existing draft was not changed.'
    })
    return
  }

  const nextDraft = decisionDraft(job, option, label)
  const drafts = read(messageDrafts)
  const binding = pairingSourceKey(source)
  const existing = drafts[binding] ?? ''
  set(messageDrafts, {
    ...drafts,
    [binding]: existing.trim().length > 0 ? `${existing}\n\n${nextDraft}` : nextDraft
  })
  set(messageSourceKey, binding)
  set(messageUi, { state: 'idle', message: '' })
}

function ItemDetails({ job }: { job: JobSnapshot }) {
  const size = read(typographySize)
  const activity = activityLine(job)
  const decisions = job.status === 'Needs you' ? job.decisions ?? [] : []
  const messageState = read(messageUi).state
  return (
    <Stack gap="xs">
      {decisions.length ? decisions.map((decision, index) => (
        <Stack key={index} gap="xs">
          <Text size={size}>
            <Text size={size} weight="medium">{`Question ${index + 1}/${decisions.length}: `}</Text>{decision.question}
          </Text>
          {decision.replies.map((reply, option) => (
            <Box key={option} paddingX="sm">
              <Stack gap="none">
                <Button
                  size={size}
                  variant="ghost"
                  disabled={messageState === 'sending' || messageState === 'unknown'}
                  onPress={() => prepareDecisionDraft(job, option, reply.label)}
                >
                  {`${String.fromCharCode(65 + option)}. ${reply.label}`}
                </Button>
                {reply.recommended && <Text size={size} weight="medium">Recommended</Text>}
                {reply.detail && <Text size={size} muted>{reply.detail}</Text>}
              </Stack>
            </Box>
          ))}
        </Stack>
      )) : (
        <Text size={size}>
          <Text size={size} weight="medium">{activity.label}:</Text> {activity.text}
        </Text>
      )}

      <Text muted size={size}>
        {job.chatTitle ? `Chat: ${job.chatTitle} · ` : null}
        Item updated <RelativeTime at={job.updatedAt} />
      </Text>
    </Stack>
  )
}

function itemKey(job: JobSnapshot) {
  return job.uid ?? `${job.source?.key ?? 'bot'}:${job.number}`
}

function NestedItem({ branch }: { branch: ItemBranch }) {
  const size = read(typographySize)
  const job = branch.job
  const key = itemKey(job)
  const expanded = read(expandedItems).includes(key)
  const botLabel = job.source?.label ?? 'Bot'
  return (
    <Stack gap="xs">
      <List>
        <ListItem onPress={() => update(expandedItems, (keys) =>
          keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key]
        )}>
          <Box direction="row" align="center" gap="xs" grow minWidth={0} height={12}>
            <StatusIcon status={job.status} />
            <Box shrink={false}>
              <Text muted size={size} weight="regular">{botLabel} #{job.number}</Text>
            </Box>
            <Box grow minWidth={0}><Text size={size} weight="regular" truncate>{job.title}</Text></Box>
            <Box shrink={false}><Text muted size={size}><RelativeTime at={branch.newestUpdate} /></Text></Box>
          </Box>
        </ListItem>
      </List>
      {expanded && (
        <Box direction="row">
          <Box width={40} shrink={false} />
          <Box grow minWidth={0}>
            <Stack gap="xs">
              <ItemDetails job={job} />
              {branch.children.map((child) => (
                <Box key={itemKey(child.job)} direction="row" gap="xs" align="start">
                  <Box width={12} shrink={false} />
                  <Box grow minWidth={0}><NestedItem branch={child} /></Box>
                </Box>
              ))}
            </Stack>
          </Box>
        </Box>
      )}
    </Stack>
  )
}

function resetMessageComposer() {
  const sourceKey = read(messageSourceKey)
  if (sourceKey) set(messageDrafts, { ...read(messageDrafts), [sourceKey]: '' })
  set(messageUi, { state: 'idle', message: '' })
}

async function sendHomeMessage() {
  const sourceKey = read(messageSourceKey)
  const body = sourceKey ? read(messageDrafts)[sourceKey] ?? '' : ''
  const source = sourceKey ? sourceIndex(read(messageSources)).get(sourceKey) : undefined
  if (!sourceKey || !source || body.trim().length === 0) return
  const operationId = `job-progress:${Date.now()}:${++messageOperationCounter}`
  set(messageUi, { state: 'sending', message: 'Resolving the exact owner Home Chat...' })
  try {
    const result = await plugin.request(
      'overview.home-message.send',
      { sourceKey: source.key, message: body, operationId },
      { timeoutMs: 60_000, signal: panelSignal }
    )
    if (!panelMounted) return
    set(messageUi, { state: result.status, message: result.message })
    if (result.status === 'sent' || result.status === 'unknown') {
      set(messageDrafts, { ...read(messageDrafts), [sourceKey]: '' })
    }
  } catch {
    if (!panelMounted) return
    set(messageUi, { state: 'error', message: 'The Home Chat message was not sent.' })
  }
}

function HomeComposer() {
  const size = read(typographySize)
  const sources = read(messageSources)
  const sourceKey = read(messageSourceKey) ?? ''
  const body = read(messageDrafts)[sourceKey] ?? ''
  const ui = read(messageUi)
  const source = sourceIndex(sources).get(sourceKey)
  const sending = ui.state === 'sending'
  const blockedAfterUnknown = ui.state === 'unknown'

  return (
    <Box padding="xs" border radius="md" background="card">
      <Stack gap="none">
        <Row gap="xs" align="center" wrap>
          <Box width={88} shrink={false}><Text size={size} muted truncate>Choose bot</Text></Box>
          <Box grow minWidth={112}>
            <Select
              label="Bot"
              labelHidden
              placeholder=""
              value={source?.key ?? ''}
              options={sources.map((candidate) => ({
                value: candidate.key,
                label: `${candidate.label} · Home Chat`
              }))}
              disabled={sending || blockedAfterUnknown}
              onChange={(value) => {
                const target = sourceIndex(sources).get(value)
                if (target) set(messageSourceKey, pairingSourceKey(target))
                set(messageUi, { state: 'idle', message: '' })
              }}
            />
          </Box>
          <Button
            size={size}
            disabled={!source || body.trim().length === 0 || sending || blockedAfterUnknown}
            onPress={sendHomeMessage}
          >
            Send
          </Button>
          <Button size={size} variant="ghost" disabled={sending} onPress={resetMessageComposer}>Clear</Button>
        </Row>

        <Row gap="xs" align="start">
          <Box width={88} paddingY="xs" shrink={false}><Text size={size} muted>Message</Text></Box>
          <Box grow minWidth={0} height={64} scroll="y">
            <Textarea
              label="Message"
              labelHidden
              rows={2}
              value={body}
              disabled={!source || sending || blockedAfterUnknown}
              onChange={(value) => {
                set(messageDrafts, { ...read(messageDrafts), [sourceKey]: value })
                if (read(messageUi).state !== 'idle') set(messageUi, { state: 'idle', message: '' })
              }}
            />
          </Box>
        </Row>

        {ui.state === 'sent' ? <Callout tone="success" icon="check" title="Sent"><Text size={size}>{ui.message}</Text></Callout> : null}
        {ui.state === 'error' ? <Callout tone="danger" icon="error" title="Not sent"><Text size={size}>{ui.message}</Text></Callout> : null}
        {ui.state === 'unknown' ? <Callout tone="warning" icon="warning" title="Outcome unknown"><Text size={size}>{ui.message}</Text></Callout> : null}
      </Stack>
    </Box>
  )
}

function HomeView() {
  const size = read(typographySize)
  const snapshot = read(currentSnapshot)
  const lastRefresh = read(matchingRefresh)
  const ui = read(refreshUi)
  const hasSelectedSources = read(selectedSourceKeys).length > 0
  const refreshing = ui.state === 'loading'
  const hasError = ui.state === 'error'
  const hasPartialError = snapshot.sources?.some((source) => source.status === 'error') ?? false
  const relativeTimeNow = read(lastRefreshNow)

  return (
    <Stack gap="md">
      <HomeComposer />

      <Row gap="sm" align="center" wrap>
        {refreshing ? (
          <Box direction="row" align="center" gap="xs" paddingX="sm" height={size === 'xs' ? 26 : 30} border radius="md">
            <Spinner label="Refreshing" labelHidden />
            <Text size={size} weight="medium" muted>Refresh</Text>
          </Box>
        ) : (
          <Button size={size} icon="refresh" disabled={!hasSelectedSources} onPress={refreshHomeNow}>Refresh</Button>
        )}
        <Text muted size={size}>Last refresh: {lastRefresh
          ? formatLastRefresh(lastRefresh.capturedAt, relativeTimeNow)
          : 'Not yet'}</Text>
      </Row>

      {hasError ? (
        <Callout tone="danger" icon="error" title="Refresh failed">
          <Text size={size}>The last successful data remains visible. Use Refresh to retry; automatic refresh stays paused until recovery.</Text>
        </Callout>
      ) : hasPartialError ? (
        <Row><Badge tone="warning">PARTIAL DATA</Badge></Row>
      ) : null}

      {!hasSelectedSources && <Text muted size={size}>Add a bot in Settings to see its Items.</Text>}
      <Stack gap="md">
        {itemSections(snapshot.jobs).map(({ title, branches }) => (
          <Stack key={title} gap="xs">
            <Text size={size} weight="medium" muted>{title}</Text>
            <Stack gap="none">
              {branches.map((branch) => (
                <NestedItem key={itemKey(branch.job)} branch={branch} />
              ))}
            </Stack>
          </Stack>
        ))}
      </Stack>
    </Stack>
  )
}

function WarningsView() {
  const size = read(typographySize)
  const snapshot = read(matchingRefresh)
  return (
    <Stack gap="md">
      <Text size={size} weight="semibold">Worker data warnings</Text>
      {!snapshot ? <Text muted size={size}>No refresh results yet.</Text> : <>
      <Text muted size={size}>
        Latest shared data from {new Date(snapshot.capturedAt).toISOString()}; this tab does not run a separate fetch.
      </Text>
      {snapshot.warnings.length === 0 ? (
        <Callout tone="neutral" icon="check" title="No worker data warnings">
          <Text size={size}>Every current Item dispatch relation has the available worker and server evidence reported by Orca.</Text>
        </Callout>
      ) : (
        snapshot.warnings.map((warning, index) => (
          <Callout key={`warning-${index}`} tone="warning" icon="warning">
            <Text size={size}>{warning}</Text>
          </Callout>
        ))
      )}
      </>}
    </Stack>
  )
}

function activeWorkerKey(worker: ActiveWorker) {
  return `${worker.source.key}:${worker.kind ?? 'worker'}:${worker.id}`
}

async function openWorkerWorkspace(worker: ActiveWorker) {
  if (!worker.workspaceId) return
  const workerKey = activeWorkerKey(worker)
  set(workspaceOpenUi, { workerKey, state: 'opening', message: `Opening ${worker.workspace ?? 'workspace'}...` })
  try {
    const result = await plugin.request(
      'overview.workspace.open',
      { sourceKey: worker.source.key, workerId: worker.id, workspaceId: worker.workspaceId },
      { timeoutMs: 30_000, signal: panelSignal }
    )
    if (!panelMounted) return
    set(workspaceOpenUi, { workerKey, state: result.status, message: result.message })
  } catch {
    if (!panelMounted) return
    set(workspaceOpenUi, { workerKey, state: 'error', message: 'The worker workspace could not be opened.' })
  }
}

function WorkerCard({ worker }: { worker: ActiveWorker }) {
  const size = read(typographySize)
  const ui = read(workspaceOpenUi)
  const key = activeWorkerKey(worker)
  const isBot = worker.kind === 'bot'
  const opening = ui.workerKey === key && ui.state === 'opening'
  return (
    <ListItem
      disabled={opening}
      onPress={worker.workspaceId ? () => void openWorkerWorkspace(worker) : undefined}
    >
      <Box padding="sm" border radius="md" background="card">
        <Stack gap="xs">
          <Row gap="xs" align="center" wrap>
            <Badge tone="success">{isBot ? 'BOT' : 'WORKER'}</Badge>
            <Text size={size} weight="semibold">Bot: {worker.source.botName}</Text>
            {!isBot ? <Text muted size={size}>Worker: {worker.agent ?? 'Not reported'}</Text> : null}
          </Row>
          <Text size={size}>{worker.title}</Text>
          <Row gap="sm" align="center" wrap>
            <Text muted size={size}>{worker.source.environment}</Text>
            {worker.workspace ? (
              <Text muted size={size}>{`${!isBot && worker.workspaceId ? 'Open workspace' : 'Workspace'}: ${worker.workspace}`}</Text>
            ) : <Text muted size={size}>Workspace not reported</Text>}
            {worker.server ? <Text muted size={size}>Server: {worker.server}</Text> : null}
            <Text muted size={size}>{isBot ? 'Updated' : 'Started'} <RelativeTime at={worker.startedAt} /></Text>
          </Row>
        </Stack>
      </Box>
    </ListItem>
  )
}

function WorkersView() {
  const size = read(typographySize)
  const snapshot = read(matchingSessionRefresh)
  const lastRefresh = snapshot
  const ui = read(sessionRefreshUi)
  const scope = read(activeSessionScope)
  const sourceKeys = read(activeSessionSourceKeys)
  const hasSelectedSources = sourceKeys.length > 0
  const refreshing = ui.state === 'loading'
  const failedSources = snapshot?.sources.filter((source) => source.status !== 'ok') ?? []
  const workers = snapshot?.workers ?? []
  const openUi = read(workspaceOpenUi)
  const relativeTimeNow = read(lastRefreshNow)

  return (
    <Stack gap="md">
      <Select
        label="Cakupan"
        value={scope}
        options={[
          { value: 'settings', label: 'Bot di Settings' },
          { value: 'all', label: 'Semua bot' }
        ]}
        onChange={changeActiveSessionScope}
      />
      <Row gap="sm" align="center" wrap>
        {refreshing ? (
          <Box direction="row" align="center" gap="xs" paddingX="sm" height={size === 'xs' ? 26 : 30} border radius="md">
            <Spinner label="Refreshing" labelHidden />
            <Text size={size} weight="medium" muted>Refresh</Text>
          </Box>
        ) : (
          <Button size={size} icon="refresh" disabled={!hasSelectedSources} onPress={refreshSessionsNow}>Refresh</Button>
        )}
        <Text muted size={size}>Last refresh: {lastRefresh
          ? formatLastRefresh(lastRefresh.capturedAt, relativeTimeNow)
          : 'Not yet'}</Text>
      </Row>

      {ui.state === 'error' ? (
        <Callout tone="danger" icon="error" title="Active session refresh failed">
          <Text size={size}>The last successful active session list remains visible. Use Refresh to retry.</Text>
        </Callout>
      ) : null}

      {failedSources.map((result, index) => (
        <Callout key={`worker-source-${index}`} tone="warning" icon="warning" title={`${result.source?.botName ?? 'Selected source'} unavailable`}>
          <Text size={size}>{result.message} Active sessions from other reachable sources remain visible.</Text>
        </Callout>
      ))}

      {!hasSelectedSources ? (
        <Text muted size={size}>{scope === 'settings'
          ? 'Add a bot in Settings to see its active bot and worker sessions.'
          : 'No authorized bot sources are currently visible.'}</Text>
      ) : !lastRefresh ? (
        <Text muted size={size}>No active session refresh results yet.</Text>
      ) : workers.length === 0 ? (
        <Callout tone="neutral" icon="check" title="No active sessions">
          <Text size={size}>Reachable sources in this scope reported no direct bot sessions or worker records with state working.</Text>
        </Callout>
      ) : (
        <List label="Active Sessions">
          {workers.map((worker) => <WorkerCard key={activeWorkerKey(worker)} worker={worker} />)}
        </List>
      )}

      {openUi.state === 'opening' ? <Spinner label={openUi.message} /> : null}
      {openUi.state === 'opened' ? <Callout tone="success" icon="check" title="Workspace opened"><Text size={size}>{openUi.message}</Text></Callout> : null}
      {openUi.state === 'unavailable' ? <Callout tone="warning" icon="warning" title="Workspace unavailable"><Text size={size}>{openUi.message}</Text></Callout> : null}
      {openUi.state === 'error' ? <Callout tone="danger" icon="error" title="Workspace not opened"><Text size={size}>{openUi.message}</Text></Callout> : null}
    </Stack>
  )
}

function addSource(key: string) {
  const current = normalizeSourceKeys(read(selectedSourceKeys))
  if (current.includes(key)) return
  set(selectedSourceKeys, [...current, key])
  const first = read(messageSources)[0]
  if (read(messageSourceKey) === null && first) set(messageSourceKey, pairingSourceKey(first))
}

function removeSource(key: string) {
  const current = normalizeSourceKeys(read(selectedSourceKeys))
  const next = current.filter((entry) => entry !== key)
  set(selectedSourceKeys, next)
}

function SourceSelectionCard({
  botName,
  hostname,
  action,
  disabled,
  background,
  onPress
}: {
  botName: string
  hostname: string
  action: 'Add' | 'Remove'
  disabled?: boolean
  background?: 'card'
  onPress: () => void
}) {
  const size = read(typographySize)
  return (
    <Box padding="sm" border radius="md" background={background}>
      <Box direction="row" gap="sm" align="start">
        <Box grow minWidth={0}>
          <Stack gap="xs">
            <Box minWidth={0}><Text size={size} weight="semibold" truncate>{botName}</Text></Box>
            <Box minWidth={0}><Text muted size={size} truncate>{hostname}</Text></Box>
          </Stack>
        </Box>
        <Box shrink={false}>
          <Button size={size} disabled={disabled} onPress={onPress}>{action}</Button>
        </Box>
      </Box>
    </Box>
  )
}

function SettingsView() {
  const size = read(typographySize)
  const sources = read(availableSources)
  const ui = read(sourcesUi)
  const selectedKeys = normalizeSourceKeys(read(selectedSourceKeys))
  const byKey = sourceIndex(sources)
  const selected = new Set(selectedKeys.map((key) => byKey.get(key)))
  const unselected = sources.filter((source) => !selected.has(source) && byKey.get(pairingSourceKey(source)) === source)
  const discoveryComplete = ui.state === 'success'
  const missingSourceDetail = discoveryComplete
    ? 'The saved bot/runtime pairing was not found.'
    : ui.state === 'error'
      ? 'Run discovery again to check this saved pairing.'
      : 'Waiting for bot source discovery.'

  return (
    <Stack gap="md">
      <Select
        label="Font size"
        value={isCompactFont(read(preferredFontSize)) ? '12' : DEFAULT_FONT_SIZE}
        options={fontSizeOptions}
        onChange={(value) => set(preferredFontSize, isCompactFont(value) ? '12' : DEFAULT_FONT_SIZE)}
      />
      <Select
        label="Active Sessions refresh"
        value={normalizeActiveSessionRefreshInterval(read(activeSessionRefreshIntervalMinutes))}
        options={activeSessionRefreshIntervalOptions}
        onChange={changeActiveSessionRefreshInterval}
      />
      <Callout tone="neutral" icon="info" title="Explicit bot sources">
        <Stack gap="none">
          <Text size={size} truncate>Local and paired bot sources.</Text>
          <Text size={size} truncate>Keeps the same bot selected across runtime restarts.</Text>
          <Text size={size} truncate>Items load only when Home refreshes.</Text>
        </Stack>
      </Callout>

      <Row gap="sm" align="center" wrap>
        <Button size={size} disabled={ui.state === 'loading'} onPress={loadSources}>Discover again</Button>
        {ui.state === 'loading' && <Spinner label="Discovering bot sources" />}
        <Text muted size={size}>{ui.message}</Text>
      </Row>

      <Text size={size} weight="semibold">Selected sources</Text>
      <Stack gap="sm">
        {selectedKeys.map((key) => {
          const source = byKey.get(key)
          return (
            <SourceSelectionCard
              key={key}
              botName={source?.botName ?? (discoveryComplete ? 'Unavailable saved source' : 'Saved source')}
              hostname={source?.environment ?? missingSourceDetail}
              action="Remove"
              background="card"
              onPress={() => removeSource(key)}
            />
          )
        })}
      </Stack>

      <Text size={size} weight="semibold">Available sources</Text>
      {unselected.length === 0 ? (
        discoveryComplete && <Text muted size={size}>No additional eligible paired bot sources are available.</Text>
      ) : (
        <Stack gap="sm">
          {unselected.map((source) => (
            <SourceSelectionCard
              key={source.key}
              botName={source.botName}
              hostname={source.environment}
              action="Add"
              onPress={() => addSource(pairingSourceKey(source))}
            />
          ))}
        </Stack>
      )}
    </Stack>
  )
}

const panelViews = [
  { value: 'home', label: 'Home' },
  { value: 'workers', label: 'Active Sessions' },
  { value: 'warnings', label: 'Warnings' },
  { value: 'settings', label: 'Settings' }
] as const

export default function Panel() {
  const tab = read(activeTab)
  const visible = panelVisible ? read(panelVisible) : false
  syncLastRefreshTick(visible && (tab === 'home' || tab === 'workers'))
  homeAutoRefresh?.sync(visible && tab === 'home' && read(selectedSourceKeys).length > 0)
  const sessionAutoRefreshEnabled = normalizeActiveSessionRefreshInterval(read(activeSessionRefreshIntervalMinutes)) !== 'off'
  sessionAutoRefresh?.sync(sessionAutoRefreshEnabled && visible && tab === 'workers' && read(activeSessionSourceKeys).length > 0)
  return (
    <Stack gap="sm">
      <Box direction="row" align="center" gap="xs" wrap={false}>
        {panelViews.map(({ value, label }) => (
          <Button
            key={value}
            size="xs"
            variant={tab === value ? 'outline' : 'ghost'}
            onPress={() => set(activeTab, value)}
          >
            {label}
          </Button>
        ))}
      </Box>
      {tab === 'home' && <HomeView />}
      {tab === 'workers' && <WorkersView />}
      {tab === 'warnings' && <WarningsView />}
      {tab === 'settings' && <SettingsView />}
    </Stack>
  )
}
