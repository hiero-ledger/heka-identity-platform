/**
 * Pacing for recordings: the agents can take their time before they answer, so that people watching
 * can follow the chat. Off unless set; the messages and the moves are the same either way.
 */

/** A whole number of milliseconds, 0 when unset; anything else stops the start rather than being guessed. */
export function milliseconds(name: string, env: NodeJS.ProcessEnv = process.env): number {
  const value = env[name]
  if (value === undefined || value === '') return 0
  const ms = Number(value)
  if (!Number.isSafeInteger(ms) || ms < 0)
    throw new Error(`${name} must be a whole number of milliseconds, not "${value}"`)
  return ms
}

export function pause(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}
