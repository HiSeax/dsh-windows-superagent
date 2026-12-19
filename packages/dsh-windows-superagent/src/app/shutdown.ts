/** Bounded shutdown: DSH's host process is force-exited 5 s after a shutdown request, so a plugin teardown that waits
 *  longer than this budget can never be acknowledged by the desktop host — the update handshake then fails. Every step
 *  here is best-effort under a shared deadline; the final session flush keeps a protected slice that normal steps must
 *  not touch, so a slow drain cannot starve state persistence. */
/** Wall-clock budget for the whole plugin teardown; DSH force-exits the host after 5 s. */
export const SHUTDOWN_BUDGET_MS = 4_000
/** Milliseconds of the budget only the protected (flush) step may use; normal steps stop this much earlier. */
export const SHUTDOWN_FLUSH_RESERVE_MS = 800

/** One deadline shared by the teardown steps. */
export interface ShutdownBudget {
  /** Milliseconds a normal (non-protected) step may still use before the shared deadline. */
  remaining(): number
  /**
   * Waits for `work` no longer than the budget allows for this step; logs and continues on timeout. A step that
   * rejects is swallowed, so one failure cannot stop the remaining teardown.
   * @param options.protected - `true` for the final flush, which may use the reserved slice.
   */
  bounded(work: Promise<unknown>, step: string, options?: { protected?: boolean }): Promise<void>
}

/** Starts a shutdown budget. `warn` receives the step name when its wait exceeded the budget. */
export function shutdownBudget(budgetMs = SHUTDOWN_BUDGET_MS, warn: (message: string) => void = () => {},
  reserveMs = SHUTDOWN_FLUSH_RESERVE_MS): ShutdownBudget {
  const end = Date.now() + budgetMs
  return {
    remaining: () => Math.max(0, end - reserveMs - Date.now()),
    async bounded(work: Promise<unknown>, step: string, options: { protected?: boolean } = {}): Promise<void> {
      const limitMs = Math.max(0, (options.protected === true ? end : end - reserveMs) - Date.now())
      let timer: ReturnType<typeof setTimeout> | undefined
      const limit = new Promise<void>(resolve => {
        timer = setTimeout(() => {
          warn(`dsh-windows-superagent shutdown step "${step}" exceeded its ${String(limitMs)} ms budget; continuing`)
          resolve()
        }, limitMs)
      })
      try {
        await Promise.race([Promise.resolve(work).then(() => undefined), limit])
      } catch {
        // A step that rejects must not stop the remaining teardown.
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    },
  }
}
