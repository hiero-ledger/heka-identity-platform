/**
 * In-memory store of trust anchors (certificates, base64 DER) learned from signed trust lists, one
 * slice per configured source id. The X509Module's `getTrustedCertificatesForVerification` reads it
 * at verification time (through `resolveTrustAnchors`), so this is a mutable singleton the agent
 * config closes over while the sources refresh asynchronously after startup. Slices are independent:
 * a failed refresh of one source never touches another's anchors. A slice ends with the lists it came
 * from: a list past its `NextUpdate` counts as absent, so after that time the slice gives no anchors.
 */
const slicesBySource = new Map<string, { anchors: string[]; endsAt?: number }>()

export const trustAnchorStore = {
  /**
   * Replace one source's anchors (called after that list is fetched + verified). `endsAt` (epoch ms) is when
   * they stop counting; without it they never do.
   */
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
