/**
 * Identifiers this demo defines, and the fixed values of the specifications it follows.
 *
 * AI Catalog requires an independently defined profile to be named by an absolute URI under its
 * author's control, compared exactly, and never reused for different requirements. The demo's
 * identifiers are versioned paths in this repository; their documents describe the requirements
 * that `src/core` implements. A change to those requirements gets a new version, not an edit.
 */

const DEMO_TREE = 'https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate'

/**
 * Signer and publisher profile "DID + Linked Domains", for any DID method with a `LinkedDomains`
 * service: the contributor DID names the publisher's origin, the origin's DID Configuration
 * confirms the DID, and an `assertionMethod` Ed25519 key of the DID signs the trust manifest (EdDSA).
 */
export const PUBLISHER_PROFILE = `${DEMO_TREE}/profiles/did-linked-domains/v1`

/**
 * Attestation type of the seller's registration: an SD-JWT VC from a registrar, presented by the
 * seller with a key-binding JWT whose `aud` is the entry identifier and `nonce` the entry digest.
 */
export const REGISTRATION_ATTESTATION_TYPE = `${DEMO_TREE}/profiles/registration-vp/v1`

/** Entry extension carrying the seller's listings URL; the seller's manifest signs it through `extensionDigests`. */
export const LISTINGS_EXTENSION = `${DEMO_TREE}/extensions/listings/v1`

/** `vct` of the registrar's credential. */
export const REGISTRATION_VCT = 'urn:heka:real-estate:registered-seller:v1'

/** DID methods whose contributors this profile is implemented for (resolution comes from the run's ledger). */
export const PROFILE_DID_METHODS = ['hedera', 'indybesu'] as const

/** AI Catalog: the protected `typ` of a Trust Manifest signature. */
export const TRUST_MANIFEST_JWS_TYP = 'ai-catalog-trust-manifest+jws'

/** The one signature algorithm of the profile. */
export const PROFILE_JWS_ALG = 'EdDSA'

/** DIF Well-Known DID Configuration. */
export const DID_CONFIGURATION_PATH = '/.well-known/did-configuration.json'
export const DID_CONFIGURATION_CONTEXT = 'https://identity.foundation/.well-known/did-configuration/v1'
export const VC_V1_CONTEXT = 'https://www.w3.org/2018/credentials/v1'
