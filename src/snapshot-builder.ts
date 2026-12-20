import type { BotSource, EvidenceState, ItemDecision, JobStatus, ProgressSnapshot } from './model'

type LooseObject = Record<string, any>

const MAX_ITEMS = 100
const MAX_WORK_RECORDS = 500
const MAX_TITLE = 1024
const MAX_NOTE = 4096
const parentItemLine = /^Parent item UID: ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})[ \t]*$/gim

function object(value: unknown, label: string): LooseObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} is not an object`)
  return value as LooseObject
}

function array(value: unknown, label: string, maximum: number): LooseObject[] {
  if (!Array.isArray(value)) throw new Error(`${label} is not an array`)
  if (value.length > maximum) throw new Error(`${label} exceeds the bounded response limit`)
  return value.map((entry, index) => object(entry, `${label}[${index}]`))
}

function text(value: unknown, label: string, maximum: number, nullable = false): string | null {
  if ((value === null || value === undefined || value === '') && nullable) return null
  if (typeof value !== 'string') throw new Error(`${label} is not a string`)
  if (value.length > maximum) throw new Error(`${label} exceeds the bounded response limit`)
  return value
}

function integer(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`${label} is not an integer`)
  return value
}

function itemStatus(source: string): JobStatus {
  if (source === 'in-progress' || source === 'in_progress') return 'In progress'
  if (source === 'waiting') return 'Waiting'
  if (source === 'needs-you' || source === 'needs_you') return 'Needs you'
  if (source === 'planned') return 'Planned'
  if (source === 'done' || source === 'completed' || source === 'closed') return 'Done'
  if (source === 'canceled' || source === 'cancelled') return 'Canceled'
  throw new Error(`Unsupported Item status: ${source}`)
}

function dispatchState(source: unknown): EvidenceState {
  if (source === 'completed') return 'Completed'
  if (source === 'working') return 'Working'
  if (source === 'waiting') return 'Waiting'
  if (source === 'failed') return 'Failed'
  if (source === 'stopped') return 'Stopped'
  if (source === 'missing') return 'Unavailable'
  return 'Unknown'
}

function optionalChildText(parent: unknown, key: string): string | null {
  if (parent === null || parent === undefined) return null
  const value = object(parent, key)[key]
  return text(value, key, MAX_NOTE, true)
}

function itemDecisions(question: LooseObject | null | undefined): ItemDecision[] {
  const decisions = question?.decisions
  if (!Array.isArray(decisions)) return []
  return decisions.slice(0, 20).flatMap((decision) => {
    if (typeof decision?.question !== 'string' || !decision.question.trim()) return []
    const replies = Array.isArray(decision.replies) ? decision.replies.slice(0, 26) : []
    return [{
      question: decision.question.slice(0, MAX_NOTE),
      replies: replies.flatMap((reply) => {
        if (typeof reply?.label !== 'string' || !reply.label.trim()) return []
        return [{
          label: reply.label.slice(0, MAX_TITLE),
          ...(typeof reply.detail === 'string' && reply.detail ? { detail: reply.detail.slice(0, MAX_NOTE) } : {}),
          recommended: reply.recommended === true
        }]
      })
    }]
  })
}

export function buildSnapshot(
  itemPayloadInput: unknown,
  workPayloadInput: unknown,
  capturedAt = Date.now(),
  source?: BotSource
): ProgressSnapshot {
  const itemPayload = object(itemPayloadInput, 'item payload')
  const workPayload = object(workPayloadInput, 'work payload')
  if (itemPayload.ok !== true || workPayload.ok !== true) throw new Error('Orca CLI returned ok=false')

  const itemResult = object(itemPayload.result, 'item result')
  const workResult = object(workPayload.result, 'work result')
  const items = array(itemResult.items, 'item result.items', MAX_ITEMS)
  const workRecords = array(workResult.items, 'work result.items', MAX_WORK_RECORDS)
  const workByDispatch = new Map<string, LooseObject>()

  for (const work of workRecords) {
    const dispatchId = text(work.dispatchId, 'work.dispatchId', 128, true)
    if (dispatchId) workByDispatch.set(dispatchId, work)
  }

  let itemDispatchLinks = 0
  let joinedDispatches = 0
  const jobs = items.map((item) => {
    const links = array(item.links ?? [], 'item.links', 200).filter((link) => link.kind === 'dispatch')
    itemDispatchLinks += links.length
    const joinedWorks: LooseObject[] = []
    const segments = links.map((link) => {
      const ref = text(link.ref, 'dispatch.ref', 128) as string
      const latest = text(link.latest, 'dispatch.latest', 128, true)
      const dispatchId = latest ?? ref
      const matchedWork = workByDispatch.get(dispatchId) ?? null
      if (matchedWork) {
        joinedDispatches += 1
        joinedWorks.push(matchedWork)
      }
      const title = text(link.title, 'dispatch.title', MAX_TITLE, true)
      return {
        label: title ?? `Dispatch ${dispatchId}`,
        state: dispatchState(link.state),
        dispatchId,
        linkedWork: matchedWork !== null
      }
    })

    const sourceStatus = text(item.status, 'item.status', 64) as string
    const status = itemStatus(sourceStatus)
    if (segments.length === 0) {
      segments.push({
        label: 'No dispatch link on this Item',
        state: status === 'In progress' ? 'Working' : status === 'Waiting' ? 'Waiting' : status === 'Needs you' ? 'On Hold' : 'Unavailable',
        dispatchId: null,
        linkedWork: false
      })
    }

    const activeWork = [...joinedWorks].sort((left, right) => {
      const leftWorking = left.state === 'working' ? 1 : 0
      const rightWorking = right.state === 'working' ? 1 : 0
      if (leftWorking !== rightWorking) return rightWorking - leftWorking
      return Number(right.startedAt ?? 0) - Number(left.startedAt ?? 0)
    })[0]

    const questionText = optionalChildText(item.question, 'text')
    const chatTitle = typeof item.chat?.title === 'string' ? item.chat.title.trim().slice(0, MAX_TITLE) : ''
    const decisions = status === 'Needs you' ? itemDecisions(item.question) : []
    const waitText = optionalChildText(item.wait, 'text')
    const activeWorkTitle = activeWork ? text(activeWork.title, 'work.title', MAX_TITLE, true) : null
    const activeEvidence = questionText ?? waitText ?? activeWorkTitle ?? `Item status: ${status}`
    const activeEvidenceSource = questionText
      ? 'Item.question.text'
      : waitText
        ? 'Item.wait.text'
        : activeWorkTitle
          ? 'bot work list.title'
          : 'Item.status'

    const assignee = object(item.assignee, 'item.assignee')
    const uid = text(item.uid, 'item.uid', 128, true)?.toLowerCase()
    const parentUids = new Set(typeof item.description === 'string'
      ? Array.from(item.description.matchAll(parentItemLine), ([, id]) => id.toLowerCase())
      : [])
    const parentItemUid = parentUids.size === 1 ? [...parentUids][0] : undefined
    const work = activeWork
      ? {
          dispatchId: text(activeWork.dispatchId, 'work.dispatchId', 128) as string,
          title: text(activeWork.title, 'work.title', MAX_TITLE) as string,
          state: text(activeWork.state, 'work.state', 64) as string,
          agent: text(activeWork.agent, 'work.agent', 128, true),
          workspace: text(activeWork.workspace, 'work.workspace', 512, true),
          server: text(activeWork.server, 'work.server', 512, true)
        }
      : null

    return {
      ...(source ? { source } : {}),
      ...(uid ? { uid } : {}),
      ...(parentItemUid ? { parentItemUid } : {}),
      number: integer(item.number, 'item.number'),
      title: text(item.title, 'item.title', MAX_TITLE) as string,
      status,
      sourceStatus,
      assignee: text(assignee.name, 'item.assignee.name', 512) as string,
      activeEvidence,
      activeEvidenceSource,
      ...(chatTitle ? { chatTitle } : {}),
      ...(decisions.length > 0 ? { decisions } : {}),
      updatedAt: integer(item.updatedAt, 'item.updatedAt'),
      segments,
      work
    }
  })

  jobs.sort((left, right) => right.updatedAt - left.updatedAt)
  const unjoinedDispatches = itemDispatchLinks - joinedDispatches
  const warnings: string[] = []
  if (unjoinedDispatches > 0) {
    warnings.push(`${unjoinedDispatches} Item dispatch link(s) had no matching work record at refresh time.`)
  }
  const missingServer = jobs.filter((job) => job.work && job.work.server === null).length
  if (missingServer > 0) {
    warnings.push(`${missingServer} matched work record(s) did not report a server; the panel does not infer one.`)
  }

  return {
    mode: 'snapshot',
    project: 'orca',
    owner: source?.botName ?? '',
    environment: source?.environment ?? '',
    capturedAt,
    newestItemAt: jobs.length > 0 ? Math.max(...jobs.map((job) => job.updatedAt)) : null,
    staleAfterMinutes: 15,
    jobs,
    relation: {
      itemDispatchLinks,
      workRecords: workRecords.length,
      joinedDispatches,
      unjoinedDispatches
    },
    sourceCommands: [
      `orca bot item list (fixed ${source?.label ?? 'selected source'}/runtime, read-only)`,
      `orca bot work list (fixed ${source?.label ?? 'selected source'}/runtime, read-only)`
    ],
    warnings,
    sources: [{ source: source ?? null, status: 'ok', message: 'Read-only Item and work data loaded.', itemCount: jobs.length }]
  }
}
