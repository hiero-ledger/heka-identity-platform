/**
 * Anchors learned from the trust lists, kept per source id. A module singleton: the agent's
 * `getTrustedCertificatesForVerification` reads it at verification time while the sources refresh in the background.
 */
const anchorsBySource = new Map<string, { anchors: string[]; endsAt?: number }>()

export const trustAnchorStore = {
  /** `endsAt` (epoch ms): when the anchors stop counting; without it they never do. */
  set(sourceId: string, anchors: string[], endsAt?: number): void {
    anchorsBySource.set(sourceId, { anchors: [...new Set(anchors)], ...(endsAt !== undefined ? { endsAt } : {}) })
  },
  /** The anchors currently learned from one source (empty until its first successful refresh and after it ends). */
  get(sourceId: string, now: number = Date.now()): string[] {
    const entry = anchorsBySource.get(sourceId)
    if (!entry || (entry.endsAt !== undefined && now > entry.endsAt)) return []
    return [...entry.anchors]
  },
  has(sourceId: string): boolean {
    return anchorsBySource.has(sourceId)
  },
  clear(): void {
    anchorsBySource.clear()
  },
}
