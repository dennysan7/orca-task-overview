import type { ProgressSnapshot } from './model'

export function emptySnapshot(capturedAt = 0): ProgressSnapshot {
  return {
    mode: 'snapshot',
    project: 'orca',
    owner: '',
    environment: '',
    capturedAt,
    newestItemAt: null,
    staleAfterMinutes: 15,
    jobs: [],
    workers: [],
    relation: { itemDispatchLinks: 0, workRecords: 0, joinedDispatches: 0, unjoinedDispatches: 0 },
    sourceCommands: [],
    warnings: [],
    sources: []
  }
}
