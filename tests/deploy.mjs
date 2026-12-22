import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { eventually, ipc } from './ops.mjs'

export const digest = (data) => createHash('sha256').update(data).digest('hex')
export const remoteFile = (env, file) => join(env.root, 'remote', file.replace(/^\//, ''))
export async function fixtures(count, test, peers = []) {
  if (!count) {
    for (const peer of peers) mkdirSync(remoteFile(peer, 'deploy-app'))
    return test(peers)
  }
  return fixture((peer) => fixtures(count - 1, test, [...peers, peer]))
}
export function bindings(page) {
  return page.evaluate(() =>
    document
      .querySelector('#app')
      .__vue_app__.config.globalProperties.$pinia.state.value.sessions.tabs.filter(
        (tab) => tab.target.type === 'ssh' && tab.phase === 'online' && !tab.target.readOnly,
      )
      .map((tab) => ({
        profileId: tab.target.profile.id,
        id: { tabId: tab.tabId, connectionId: tab.connectionId },
      })),
  )
}
export function template(targets, overrides = {}) {
  return {
    id: randomUUID(),
    rev: 0,
    name: 'Fixture deployment',
    members: targets.map((t) => t.profileId),
    environment: '',
    directory: '/deploy-app',
    artifactName: 'app.tar.gz',
    newFileMode: 0o644,
    parameters: [],
    preflight: { minFreeMib: 64, service: '', port: null },
    steps: [],
    schedule: { concurrency: 2, batchSize: 2, timeoutSeconds: 30, stopOnFailure: true },
    approveEachBatch: true,
    approvePublish: true,
    health: [],
    rollback: { restoreArtifact: true, removeNewArtifact: false, script: '', timeoutSeconds: 15 },
    ...overrides,
  }
}
export const save = (p, t) => ipc(p, 'deploy_template_save', { template: t })
export async function preview(p, t, targets, artifactPath = null, values = {}) {
  return ipc(p, 'deploy_preview', {
    request: {
      template: { id: t.id, rev: t.rev },
      release: 'fixture-release-v1',
      targets,
      artifactPath,
      values,
      keepOutput: true,
    },
  })
}
export const readStatus = (p) => ipc(p, 'deploy_status')
export function status(p, check, label, timeout = 45000) {
  return eventually(
    async () => {
      const state = await readStatus(p)
      return state && check(state) ? state : false
    },
    label,
    timeout,
  )
}
export const gate = (p, name, wave) =>
  status(
    p,
    (s) => {
      const gate = s.header.gate
      return gate && s.header.stages[gate.stage].name === name && (!wave || gate.wave === wave)
    },
    name,
  )
export async function control(p, s, action, gateId = null) {
  await ipc(p, 'deploy_control', { run: s.header.run, action, gate: gateId })
}
export const approve = (p, s) => control(p, s, 'approve', s.header.gate.id)
export async function finished(p, run) {
  const state = await status(
    p,
    (s) => s.header.run === run && s.header.endedAt,
    'finished deployment',
  )
  // The journal is persisted before the next preview can acquire the lease.
  await eventually(async () => {
    const history = await ipc(p, 'deploy_history_read', { run })
    return history.header.endedAt
  }, 'finished journal')
  await delay(150)
  return state
}
export const step = (state, row, name) =>
  state.rows[row].steps[state.header.stages.findIndex((s) => s.name === name)]
export async function start(p, t, targets, artifactPath = null, values = {}) {
  const review = await preview(p, t, targets, artifactPath, values)
  await ipc(p, 'deploy_start', { token: review.token })
  return review
}
