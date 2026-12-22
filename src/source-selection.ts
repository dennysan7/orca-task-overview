import type { BotSource } from './model'

export function pairingSourceKey(source: BotSource): string {
  return `pairing:${source.selector}::${source.botId}`
}

export function sourceIndex(sources: readonly BotSource[]): Map<string, BotSource> {
  const index = new Map<string, BotSource>()
  const ambiguous = new Set<string>()
  for (const source of sources) {
    for (const key of [source.key, pairingSourceKey(source), `${source.environment}::${source.botId}`]) {
      if (ambiguous.has(key)) continue
      const previous = index.get(key)
      if (previous && previous.key !== source.key) {
        index.delete(key)
        ambiguous.add(key)
      } else {
        index.set(key, source)
      }
    }
  }
  return index
}
