/**
 * ETSI service type identifiers the service reads from trust lists and writes into its own.
 *
 * Which of them make a certificate an issuer anchor is decided where the lists are read: `eu-lote.ts` for the lists
 * of ETSI TS 119 602 and `eu-trust-anchor-ingestion.service.ts` for the XML lists of ETSI TS 119 612.
 */

const TL_PREFIX = 'http://uri.etsi.org/TrstSvc/Svctype/'
const LOTE_PREFIX = 'http://uri.etsi.org/19602/SvcType/'

/** ETSI TS 119 612 service types of attestation providers, which `@owf/eudi-tl`'s `ServiceType` doesn't have. */
export const EU_TL_SERVICE_TYPE = {
  /** Issuance of qualified electronic attestations of attributes. */
  eaaQ: `${TL_PREFIX}EAA/Q`,
  /** Issuance of non-qualified electronic attestations of attributes: the type of the entries in Heka's own lists. */
  eaa: `${TL_PREFIX}EAA`,
} as const

/** ETSI TS 119 602 service types. */
export const EU_LOTE_SERVICE_TYPE = {
  pidIssuance: `${LOTE_PREFIX}PID/Issuance`,
  pidRevocation: `${LOTE_PREFIX}PID/Revocation`,
  pubEaaIssuance: `${LOTE_PREFIX}PubEAA/Issuance`,
  pubEaaRevocation: `${LOTE_PREFIX}PubEAA/Revocation`,
  /** Issuance of access certificates to relying parties. Never a credential issuer anchor. */
  wrpacIssuance: `${LOTE_PREFIX}WRPAC/Issuance`,
} as const
