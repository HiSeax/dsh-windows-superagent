/** Default deployment and machine fixtures for tests. */
import type { Volatile } from '@deepseek-ai/cordis'
import type { Deployment, Machine } from '../../src/deployment.ts'
import { NO_HEARTBEAT } from '../../src/app/heartbeat.ts'
import { DEFAULTS as JOBS_RING_DEFAULTS } from '../../src/app/selfclean/jobs-ring.ts'
import { IDLE_RESTART_DEFAULTS } from '../../src/app/selfclean/idle-restart.ts'
import { DEFAULTS as SESSION_SWEEP_DEFAULTS } from '../../src/app/selfclean/session-sweep.ts'
import { DEFAULT_ORCHESTRATOR_TOOLS, DEFAULT_WORKER_TOOLS } from '../../src/app/tool-policy.ts'

/** Mutable Volatile reference for simulating live configuration updates. */
export const reference = <T>(value: T): Volatile<T> & { set(next: T): void } => {
  let current = value
  return { get: () => current as never, set: next => { current = next } }
}
export const testMachine = (overrides: Partial<Machine> = {}): Machine => ({
  stateDir: '/tmp/dsh-windows-superagent-test', promptMaxChars: reference(100000),
  orchestratorTools: { allow: reference([...DEFAULT_ORCHESTRATOR_TOOLS]) }, workerTools: { allow: reference([...DEFAULT_WORKER_TOOLS]) },
  admissionContextMaxPages: reference(10),
  admissionContextTimeoutMs: reference(15000), heartbeat: NO_HEARTBEAT,
  wakeOnTeammateReport: reference(true),
  jobsRingEnabled: reference(JOBS_RING_DEFAULTS.enabled), jobsRingSweepIntervalMs: reference(JOBS_RING_DEFAULTS.sweepIntervalMs),
  jobsRingSettledRetainBytes: reference(JOBS_RING_DEFAULTS.settledRetainBytes), jobsRingConsumeUnread: reference(JOBS_RING_DEFAULTS.consumeUnread),
  idleRestart: { enabled: reference(IDLE_RESTART_DEFAULTS.enabled), rssThresholdMB: reference(IDLE_RESTART_DEFAULTS.rssThresholdMB),
    sampleIntervalMs: reference(IDLE_RESTART_DEFAULTS.sampleIntervalMs), idleGraceMs: reference(IDLE_RESTART_DEFAULTS.idleGraceMs),
    watchdogUrl: reference(IDLE_RESTART_DEFAULTS.watchdogUrl), failureCooldownMs: reference(IDLE_RESTART_DEFAULTS.failureCooldownMs) },
  sessionSweep: { enabled: reference(SESSION_SWEEP_DEFAULTS.enabled), archiveOnEnd: reference(SESSION_SWEEP_DEFAULTS.archiveOnEnd),
    sweepIntervalMs: reference(SESSION_SWEEP_DEFAULTS.sweepIntervalMs), retentionMs: reference(SESSION_SWEEP_DEFAULTS.retentionMs) },
  ...overrides,
})
export const testDeployment = (overrides: Partial<Deployment> = {}): Deployment & { github: NonNullable<Deployment['github']> } => ({
  ...testMachine(), local: { root: '/tmp/dsh-windows-superagent-test/workspace/repo', created: false }, repository: 'acme/widgets',
  github: { cli: '/bin/false', login: 'agent-bot', noreply: '7+agent-bot@users.noreply.github.com' },
  feishu: { cli: '/bin/false', botId: 'ou_bot', appId: 'cli_bot', brand: 'feishu', name: 'Widgets Bot' },
  ...overrides,
})
