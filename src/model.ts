export type JobStatus = 'Needs you' | 'In progress' | 'Waiting' | 'Planned' | 'Done' | 'Canceled'

export type EvidenceState =
  | 'Completed'
  | 'Working'
  | 'Waiting'
  | 'On Hold'
  | 'Failed'
  | 'Stopped'
  | 'Unavailable'
  | 'Unknown'

export type EvidenceSegment = {
  label: string
  state: EvidenceState
  dispatchId: string | null
  linkedWork: boolean
}

export type WorkEvidence = {
  dispatchId: string
  title: string
  state: string
  agent: string | null
  workspace: string | null
  server: string | null
}

export type ActiveWorker = {
  id: string
  kind?: 'bot' | 'worker'
  source: BotSource
  title: string
  agent: string | null
  workspace: string | null
  workspaceId: string | null
  server: string | null
  startedAt: number
}

export type WorkspaceOpenResult = {
  status: 'opened' | 'unavailable' | 'error'
  message: string
}

export type BotSource = {
  key: string
  botId: string
  botName: string
  label: string
  runtimeId: string
  selector: string
  environment: string
}

export type SourceRefreshResult = {
  source: BotSource | null
  status: 'ok' | 'partial' | 'error'
  message: string
  itemCount: number
}

export type HomeChatTarget = {
  source: BotSource
  sessionId: string
  homeOf: 'owner'
}

export type HomeMessageResult = {
  status: 'sent' | 'error' | 'unknown'
  target: HomeChatTarget | null
  requestId: string | null
  message: string
}

export type ItemDecision = {
  question: string
  replies: readonly { label: string; detail?: string; recommended?: boolean }[]
}

export type JobSnapshot = {
  source?: BotSource
  uid?: string
  parentItemUid?: string
  number: number
  title: string
  status: JobStatus
  sourceStatus: string
  assignee: string
  activeEvidence: string
  activeEvidenceSource: string
  chatTitle?: string
  decisions?: readonly ItemDecision[]
  updatedAt: number
  segments: readonly EvidenceSegment[]
  work: WorkEvidence | null
}

export type ProgressSnapshot = {
  mode: 'snapshot'
  project: 'orca'
  owner: string
  environment: string
  capturedAt: number
  newestItemAt: number | null
  staleAfterMinutes: number
  jobs: readonly JobSnapshot[]
  workers: readonly ActiveWorker[]
  relation: {
    itemDispatchLinks: number
    workRecords: number
    joinedDispatches: number
    unjoinedDispatches: number
  }
  sourceCommands: readonly string[]
  warnings: readonly string[]
  sources?: readonly SourceRefreshResult[]
}

export type ActiveSessionsSnapshot = {
  capturedAt: number
  workers: readonly ActiveWorker[]
  sources: readonly SourceRefreshResult[]
}

export type RefreshState =
  | { status: 'ok'; attemptedAt: number; message: string }
  | { status: 'error'; attemptedAt: number; message: string }
