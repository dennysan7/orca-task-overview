import type { BotSource, HomeMessageResult, ProgressSnapshot } from './model'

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
    'overview.sources.list': {
      input: Record<string, never>
      output: { sources: readonly BotSource[] }
    }
    'overview.home-message.send': {
      input: { sourceKey: string; message: string; operationId: string }
      output: HomeMessageResult
    }
  }
}

export {}
