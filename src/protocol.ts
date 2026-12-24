import type { ActiveSessionsSnapshot, BotSource, HomeMessageResult, ProgressSnapshot, WorkspaceOpenResult } from './model'

declare module 'orca' {
  interface PluginRequests {
    'overview.snapshot.refresh': {
      input: { sourceKeys: readonly string[] }
      output: ProgressSnapshot
    }
    'overview.snapshot.refresh-selected': {
      input: Record<string, never>
      output: ProgressSnapshot
    }
    'overview.sessions.refresh': {
      input: { sourceKeys: readonly string[] }
      output: ActiveSessionsSnapshot
    }
    'overview.sources.list': {
      input: Record<string, never>
      output: { sources: readonly BotSource[] }
    }
    'overview.home-message.send': {
      input: { sourceKey: string; message: string; operationId: string }
      output: HomeMessageResult
    }
    'overview.workspace.open': {
      input: { sourceKey: string; workerId: string; workspaceId: string }
      output: WorkspaceOpenResult
    }
  }
}

export {}
