import type { EuListIngestion, EuTrustedEntityList } from '../eu-trust-anchor-ingestion.service'
import type { TrustSource, VerifiedCredentialKind } from './trust-source'
import type { TrustedIssuerX509 } from '@credo-ts/core'
import type { Logger } from 'common/logger'

import { LIST_NEXT_UPDATE_GRACE_MS } from '../eu-trust-anchor-ingestion.service'

/**
 * The issuers of the EU trust lists of one kind (`lotl` or `lote`), as the ingestion last accepted them.
 *
 * The lists are kept by location. A refresh replaces the lists it could load. A list that failed keeps its last
 * accepted copy, so that an outage of one publisher takes nothing away, but no copy outlives its `NextUpdate`: from
 * then on the list contributes nothing until it loads again.
 *
 * A PID provider is trusted for the PID credential types and for nothing else, and the providers of every other
 * category for every other type.
 */
export class EuListTrustSource implements TrustSource {
  private lists = new Map<string, EuTrustedEntityList>()

  public constructor(
    private readonly name: 'lotl' | 'lote',
    private readonly ingest: () => Promise<EuListIngestion>,
    private readonly logger: Logger,
  ) {}

  public trustedIssuers({ isPid }: VerifiedCredentialKind): TrustedIssuerX509[] {
    this.dropExpiredLists()
    return [...this.lists.values()]
      .flatMap((list) => list.entities)
      .filter((entity) => (entity.category === 'pid') === isPid)
      .map(({ issuance, status }) => ({ method: 'x509', issuance, ...(status ? { status } : {}) }))
  }

  public async refresh(): Promise<boolean> {
    let ingestion: EuListIngestion
    try {
      ingestion = await this.ingest()
    } catch (error) {
      // Nothing says which lists the source has now, so every accepted copy stays until its own NextUpdate
      this.logger.warn(
        { source: this.name, reason: error instanceof Error ? error.message : String(error), kept: this.lists.size },
        `Verifier trust: the ${this.name} source could not be refreshed; the lists accepted before stay in use until their NextUpdate`,
      )
      return false
    }

    // A list the source no longer has is gone with this assignment
    const lists = new Map(ingestion.lists.map((list) => [list.location, list]))
    const kept: string[] = []
    for (const { location } of ingestion.failed) {
      const lastAccepted = this.lists.get(location)
      if (lastAccepted) {
        lists.set(location, lastAccepted)
        kept.push(location)
      }
    }
    this.lists = lists
    if (kept.length > 0) {
      this.logger.warn(
        { source: this.name, kept },
        `Verifier trust: ${kept.length} ${this.name} list(s) that were not accepted stay in use in their last accepted copy until their NextUpdate`,
      )
    }
    // One list failing among others is that list's own trouble. Every list failing looks like an outage on this side
    return ingestion.lists.length > 0 || ingestion.failed.length === 0
  }

  /** Runs on every read, so that a copy ends at its `NextUpdate` and not at the refresh after it. */
  private dropExpiredLists(): void {
    for (const [location, list] of this.lists) {
      if (list.nextUpdate && list.nextUpdate.getTime() + LIST_NEXT_UPDATE_GRACE_MS < Date.now()) {
        this.lists.delete(location)
        this.logger.warn(
          { source: this.name, location, nextUpdate: list.nextUpdate.toISOString() },
          `Verifier trust: the accepted copy of ${location} is past its NextUpdate and contributes no issuer until the list loads again`,
        )
      }
    }
  }
}
