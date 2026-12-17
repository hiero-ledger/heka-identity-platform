/**
 * Anchors learned from the trust lists, one slice per source id. A module singleton: the agent's
 * `getTrustedCertificatesForVerification` reads it at verification time while the sources refresh in the background.
 */
const slicesBySource = new Map<string, { anchors: string[]; endsAt?: number }>()

export const trustAnchorStore = {
  /** `endsAt` (epoch ms): when the anchors stop counting; without it they never do. */
  set(sourceId: string, anchors: string[], endsAt?: number): void {
    slicesBySource.set(sourceId, { anchors: [...new Set(anchors)], ...(endsAt !== undefined ? { endsAt } : {}) })
  },
  /** The anchors currently learned from one source (empty until its first successful refresh and after it ends). */
  get(sourceId: string, now: number = Date.now()): string[] {
    const slice = slicesBySource.get(sourceId)
    if (!slice || (slice.endsAt !== undefined && now > slice.endsAt)) return []
    return [...slice.anchors]
  },
  has(sourceId: string): boolean {
    return slicesBySource.has(sourceId)
  },
  clear(): void {
    slicesBySource.clear()
  },
}
