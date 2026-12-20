import { buildSnapshot } from './snapshot-builder'
import type { BotSource } from './model'

export const AVERY_SOURCE: BotSource = {
  key: '22222222-2222-4222-8222-222222222222::33333333-3333-4333-8333-333333333333',
  botId: '33333333-3333-4333-8333-333333333333',
  botName: 'Avery - Product Support',
  label: 'Avery',
  runtimeId: '22222222-2222-4222-8222-222222222222',
  selector: '44444444-4444-4444-8444-444444444444',
  environment: 'branch-a.example.invalid'
}

export const AVERY_SOURCE_KEY = AVERY_SOURCE.key

export const snapshot = buildSnapshot(
  { ok: true, result: { items: [{
    number: 101,
    title: 'Review the documentation draft',
    status: 'waiting',
    updatedAt: 1000,
    assignee: { name: AVERY_SOURCE.botName },
    wait: { text: 'Waiting for the review.' }
  }] } },
  { ok: true, result: { items: [] } },
  2000,
  AVERY_SOURCE
)
