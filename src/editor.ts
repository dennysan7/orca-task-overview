import type {} from 'orca/frame'
import { AutoRefreshController, systemAutoRefreshClock } from './auto-refresh'
import { FONT_SIZE_KEY, isCompactFont } from './appearance'
import { itemSections, type ItemBranch } from './item-hierarchy'
import type { ProgressSnapshot } from './model'
import { statusIconFile } from './status-icons'
import type {} from './protocol'

const items = document.querySelector<HTMLDivElement>('#items')!
const notice = document.querySelector<HTMLParagraphElement>('#notice')!
const refreshButton = document.querySelector<HTMLButtonElement>('#refresh')!
const lastRefresh = document.querySelector<HTMLTimeElement>('#last-refresh')!
const lifetime = new AbortController()
const relativeTime = new Intl.RelativeTimeFormat(orca.locale || 'en', { numeric: 'auto', style: 'short' })

function setTime(time: HTMLTimeElement, timestamp: number, now: number) {
  const seconds = Math.round((timestamp - now) / 1000)
  const magnitude = Math.abs(seconds)
  const date = new Date(timestamp)
  time.dateTime = date.toISOString()
  time.title = date.toLocaleString(orca.locale)
  if (magnitude < 60) time.textContent = relativeTime.format(seconds, 'second')
  else if (magnitude < 3600) time.textContent = relativeTime.format(Math.round(seconds / 60), 'minute')
  else if (magnitude < 86400) time.textContent = relativeTime.format(Math.round(seconds / 3600), 'hour')
  else time.textContent = relativeTime.format(Math.round(seconds / 86400), 'day')
}

function label(className: string, text: string) {
  const element = document.createElement('span')
  element.className = className
  element.textContent = text
  return element
}

function itemRow(branch: ItemBranch, expanded: Set<string>, now: number): HTMLDetailsElement {
  const { job } = branch
  const details = document.createElement('details')
  const key = job.uid ?? `${job.source?.key ?? 'bot'}:${job.number}`
  details.dataset.key = key
  details.open = expanded.has(key)

  const summary = document.createElement('summary')
  const icon = document.createElement('img')
  icon.src = `./assets/status/${statusIconFile[job.status]}.png`
  icon.width = 12
  icon.height = 12
  icon.alt = job.status
  const title = label('item-title', job.title)
  title.title = job.title
  const time = document.createElement('time')
  setTime(time, branch.newestUpdate, now)
  summary.append(icon, label('item-number', `${job.source?.label ?? 'Bot'} #${job.number}`), title, time)

  const body = document.createElement('div')
  body.className = 'item-body'
  if (job.status === 'Needs you' && job.decisions?.length) {
    for (const [index, decision] of job.decisions.entries()) {
      const group = document.createElement('div')
      group.className = 'decision-group'
      const question = document.createElement('p')
      const prefix = document.createElement('strong')
      prefix.textContent = `Question ${index + 1}/${job.decisions.length}: `
      question.append(prefix, decision.question)
      group.append(question)
      if (decision.replies.length) {
        const options = document.createElement('ol')
        options.type = 'A'
        for (const reply of decision.replies) {
          const option = document.createElement('li')
          option.append(label('decision-label', reply.label))
          if (reply.recommended) option.append(label('decision-label', 'Recommended'))
          if (reply.detail) option.append(label('decision-detail', reply.detail))
          options.append(option)
        }
        group.append(options)
      }
      body.append(group)
    }
  } else {
    const activity = document.createElement('p')
    activity.textContent = `${job.status}: ${job.activeEvidence}`
    body.append(activity)
  }
  if (job.chatTitle) {
    const chat = document.createElement('p')
    chat.className = 'item-chat'
    chat.textContent = `Chat: ${job.chatTitle}`
    body.append(chat)
  }
  for (const child of branch.children) body.append(itemRow(child, expanded, now))
  details.append(summary, body)
  return details
}

function showSnapshot(snapshot: ProgressSnapshot) {
  const expanded = new Set(Array.from(items.querySelectorAll<HTMLDetailsElement>('details[open]'),
    (details) => details.dataset.key ?? ''))
  const focusedRow = (document.activeElement?.closest('details') as HTMLDetailsElement | null)?.dataset.key
  const now = Date.now()
  const sections = itemSections(snapshot.jobs).map(({ title, branches }) => {
    const section = document.createElement('section')
    const heading = document.createElement('h2')
    heading.textContent = title
    section.append(heading, ...branches.map((branch) => itemRow(branch, expanded, now)))
    return section
  })
  items.replaceChildren(...sections)
  if (focusedRow) {
    Array.from(items.querySelectorAll<HTMLDetailsElement>('details'))
      .find((details) => details.dataset.key === focusedRow)
      ?.querySelector('summary')?.focus({ preventScroll: true })
  }
  setTime(lastRefresh, snapshot.capturedAt, now)
  const hasPartialData = snapshot.sources?.some((source) => source.status === 'error')
  notice.textContent = hasPartialData ? 'Some selected sources could not be refreshed.' :
    sections.length === 0 ? 'No open Items.' : ''
  notice.hidden = !notice.textContent
}

async function refresh() {
  refreshButton.disabled = true
  try {
    const fontSize = await orca.storage.get(FONT_SIZE_KEY).catch(() => null)
    document.documentElement.classList.toggle('font-compact', isCompactFont(fontSize))
    const snapshot = await orca.plugin.request('overview.snapshot.refresh-selected', {}, {
      timeoutMs: 60_000,
      signal: lifetime.signal
    })
    if (lifetime.signal.aborted) return false
    if (snapshot.sources?.length === 0) {
      items.replaceChildren()
      lastRefresh.textContent = 'Not yet'
      notice.textContent = 'Add a bot in the Task Overview sidebar Settings.'
      notice.hidden = false
      return true
    }
    showSnapshot(snapshot)
    return true
  } catch {
    if (!lifetime.signal.aborted) {
      notice.textContent = 'Refresh failed. Select Refresh to retry.'
      notice.hidden = false
    }
    return false
  } finally {
    refreshButton.disabled = false
  }
}

const controller = new AutoRefreshController(systemAutoRefreshClock, 60_000, refresh)
let intersecting = false
const syncVisibility = () => controller.sync(intersecting && !document.hidden)
const observer = new IntersectionObserver(([entry]) => {
  intersecting = entry.isIntersecting
  syncVisibility()
})

async function start() {
  await orca.document!.get()
  refreshButton.addEventListener('click', () => void controller.requestManual(), { signal: lifetime.signal })
  document.addEventListener('visibilitychange', syncVisibility, { signal: lifetime.signal })
  observer.observe(document.querySelector('main')!)
}

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return
  lifetime.abort()
  observer.disconnect()
  controller.dispose()
})
void start().catch(() => {
  notice.textContent = 'Task Overview could not open.'
})
