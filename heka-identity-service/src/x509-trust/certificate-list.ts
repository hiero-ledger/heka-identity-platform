import { X509Certificate } from '@credo-ts/core'

/** Split a config value into per-certificate tokens (PEM blocks, or comma/whitespace-separated base64). */
function tokenizeCertificateList(raw: string): string[] {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return []
  const pemBlocks = trimmed.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)
  return pemBlocks ?? trimmed.split(/[\s,]+/).filter(Boolean)
}

/** Strip PEM armor + all whitespace → canonical base64 DER, for byte-pinned comparison. */
export function normalizeBase64Certificate(input: string): string {
  return input.replace(/-----(?:BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '')
}

/** Parse a signer-cert-list config value into normalized base64 DER strings, one per certificate. */
export function parseSignerCertificates(raw: string): string[] {
  return tokenizeCertificateList(raw).map(normalizeBase64Certificate).filter(Boolean)
}

/** Parse a curated-anchor-list config value into `X509Certificate`s. */
export function parseConfiguredAnchors(raw: string): X509Certificate[] {
  return tokenizeCertificateList(raw).map((token) => X509Certificate.fromEncodedCertificate(token.trim()))
}
