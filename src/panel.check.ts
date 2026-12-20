import { defineCheck } from 'orca/testing'
import { buildSnapshot } from './snapshot-builder'
import { AVERY_SOURCE, snapshot } from './test-fixtures'
import type { BotSource } from './model'

const now = Date.now()
const MORGAN_SOURCE: BotSource = {
  key: '55555555-5555-4555-8555-555555555555::66666666-6666-4666-8666-666666666666',
  botId: '66666666-6666-4666-8666-666666666666',
  botName: 'Morgan - Engineering',
  label: 'Morgan',
  runtimeId: '55555555-5555-4555-8555-555555555555',
  selector: 'local',
  environment: 'Local'
}
const RILEY_SOURCE: BotSource = {
  key: '55555555-5555-4555-8555-555555555555::77777777-7777-4777-8777-777777777777',
  botId: '77777777-7777-4777-8777-777777777777',
  botName: 'Riley - Documentation',
  label: 'Riley',
  runtimeId: '55555555-5555-4555-8555-555555555555',
  selector: 'local',
  environment: 'Local'
}
const previewSources = [AVERY_SOURCE, MORGAN_SOURCE, RILEY_SOURCE]
const previewKeys = previewSources.map((source) => source.key)

function previewItems(source: BotSource, items: readonly object[]) {
  return buildSnapshot(
    { ok: true, result: { items: items.map((item) => ({ ...item, assignee: { name: source.botName } })) } },
    { ok: true, result: { items: [] } },
    now - 45_000,
    source
  ).jobs
}

const preview = {
  ...snapshot,
  capturedAt: now - 45_000,
  jobs: [
    ...previewItems(AVERY_SOURCE, [
      {
        number: 104, title: 'Choose a date for the onboarding workshop', status: 'needs-you',
        updatedAt: now - 120_000,
        chat: { kind: 'chat', title: 'workshop-planning' },
        question: {
          text: 'Which date works for the workshop?',
          decisions: [{
            question: 'Which date works for the workshop?',
            replies: [
              { label: 'Tuesday morning', detail: 'All facilitators are available.', recommended: true },
              { label: 'Thursday afternoon', detail: 'Allows extra prep time.' }
            ]
          }]
        }
      }
    ]),
    ...previewItems(MORGAN_SOURCE, [
      { number: 21, title: 'Check the starter project on Windows', status: 'in-progress', updatedAt: now - 420_000 },
      { number: 22, title: 'Prepare a build for the sample app', status: 'planned', updatedAt: now - 3_600_000 }
    ]),
    ...previewItems(RILEY_SOURCE, [
      { number: 36, title: 'Review the documentation draft', status: 'waiting',
        updatedAt: now - 900_000, wait: { text: 'Waiting for the final review.' } },
      { number: 37, title: 'Prepare the tutorial checklist', status: 'planned', updatedAt: now - 7_200_000 }
    ])
  ]
}

export default defineCheck({
  home: {
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
      'overview.snapshot.refresh': () => snapshot
    }
  },
  screenshot: {
    storage: { selectedSourceKeys: previewKeys, homeChatSourceKey: AVERY_SOURCE.key },
    persisted: { plugin: { lastSuccessfulRefresh: { sourceKeys: previewKeys, snapshot: preview } } },
    requests: {
      'overview.sources.list': () => ({ sources: previewSources }),
      'overview.snapshot.refresh': () => preview
    }
  }
})
