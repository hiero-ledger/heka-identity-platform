import { StaticAnchors } from './staticAnchors'
import { trustAnchorStore } from './trustAnchorStore'
import { isClassifiedSubject, resolveTrustAnchors } from './trustResolver'
import { TrustSourceConfig } from './trustSources'
import { TrustSubject } from './trustSubject'

/**
 * The learned anchors of the sources selected for `subject`, plus the static sets of its trust domain. A type that
 * a source classifies gets the classifying sources' anchors only: otherwise any leaf under the service root could
 * issue, say, the EU PID `vct`.
 */
export function composeTrustedCertificates(
  sources: TrustSourceConfig[],
  subject: TrustSubject,
  staticSets: StaticAnchors,
  store: Pick<typeof trustAnchorStore, 'get'> = trustAnchorStore
): string[] {
  const learned = resolveTrustAnchors(sources, subject, store)
  if (subject.role === 'access-certificate-authority') {
    return unique([...learned, ...staticSets.serviceRoots, ...staticSets.requestSigners])
  }
  if (isClassifiedSubject(sources, subject)) return unique(learned)
  if (subject.format === 'mso_mdoc') return unique([...learned, ...staticSets.mdocIssuers])
  if (subject.format === 'dc+sd-jwt') return unique([...learned, ...staticSets.serviceRoots])
  return unique([...learned, ...staticSets.serviceRoots, ...staticSets.mdocIssuers])
}

const unique = (certificates: string[]): string[] => [...new Set(certificates)]
