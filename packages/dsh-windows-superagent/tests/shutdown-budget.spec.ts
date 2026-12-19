/** The bounded shutdown budget: DSH force-exits a host 5 s after a shutdown request, so every teardown step must finish
 *  inside the shared deadline or be abandoned with a warning, and the final flush keeps its protected slice. */
import { describe, expect, it, vi } from 'vitest'
import { SHUTDOWN_BUDGET_MS, SHUTDOWN_FLUSH_RESERVE_MS, shutdownBudget } from '../src/app/shutdown.ts'

describe('shutdownBudget', () => {
  it('completes a fast step and keeps the rest of the budget', async () => {
    const warn = vi.fn()
    const budget = shutdownBudget(1000, m => warn(m))
    await budget.bounded(Promise.resolve('work'), 'fast step')
    expect(warn).not.toHaveBeenCalled()
    expect(budget.remaining()).toBeLessThanOrEqual(1000)
    expect(budget.remaining()).toBeGreaterThan(0)
  })

  it('cuts off a hung step after the remaining budget, warns, and lets teardown continue', async () => {
    const warn = vi.fn()
    const budget = shutdownBudget(250, m => warn(m), 0)
    const started = Date.now()
    await budget.bounded(new Promise(() => { /* never settles */ }), 'hung step')
    const waited = Date.now() - started
    expect(waited).toBeGreaterThanOrEqual(200)
    expect(waited).toBeLessThan(1000)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('hung step')
  })

  it('keeps normal steps away from the protected flush slice', async () => {
    const budget = shutdownBudget(1200)
    const started = Date.now()
    await budget.bounded(new Promise(() => { /* hung */ }), 'slow drain')
    const waited = Date.now() - started
    expect(waited).toBeGreaterThanOrEqual(1200 - SHUTDOWN_FLUSH_RESERVE_MS - 100)
    expect(waited).toBeLessThan(1200 - SHUTDOWN_FLUSH_RESERVE_MS + 150)
    expect(budget.remaining()).toBe(0)
  })

  it('lets the protected flush step use the reserved slice', async () => {
    const budget = shutdownBudget(1200)
    const started = Date.now()
    await budget.bounded(new Promise(() => { /* hung */ }), 'session flush', { protected: true })
    const waited = Date.now() - started
    expect(waited).toBeGreaterThanOrEqual(1100)
    expect(waited).toBeLessThan(2500)
  })

  it('continues past a step that rejects', async () => {
    const budget = shutdownBudget(1000)
    await expect(budget.bounded(Promise.reject(new Error('boom')), 'rejecting step')).resolves.toBeUndefined()
    expect(budget.remaining()).toBeGreaterThan(0)
  })

  it('keeps the whole plugin teardown within the DSH 5 s force-exit budget', () => {
    expect(SHUTDOWN_BUDGET_MS).toBeLessThan(5000)
  })
})
