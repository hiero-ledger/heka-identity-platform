# DID + Linked Domains publisher profile, version 1

|                |                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Identifier     | `https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/profiles/did-linked-domains/v1` |
| Kind           | AI Catalog signer profile, with the publisher binding of ARD v1.0                                                      |
| Defined by     | the A2A real estate demo of Heka Identity Platform                                                                     |
| Implementation | [`src/core`](../../../src/core) (`verify.ts`, `trust-manifest.ts`, `domain-linkage.ts`, `did-document.ts`)             |

The requirements of this version do not change. A different set of requirements gets a new identifier (`v2`), as AI Catalog requires of an independently defined profile.

The key words MUST, MUST NOT, SHOULD and MAY are to be read as described in RFC 2119 and RFC 8174.

## Purpose

[AI Catalog](https://github.com/Agent-Card/ai-catalog/blob/579333fa30f843e7573deab9e2b2aa6b1b28f2a2/specification/ai-catalog.md) lets a contributor sign a Trust Manifest under a named signer profile, and [ARD v1.0](https://github.com/ards-project/ard-spec) §4.5.1 makes a manifest the publisher's when its contributor denotes the publisher domain of the entry's identifier. AI Catalog defines one such profile, `did:web`, where the domain itself is the DID.

This profile gives the same binding to a DID on a ledger. The contributor DID and the publisher's domain each name the other, using DIF [Well-Known DID Configuration](https://identity.foundation/.well-known/resources/did-configuration/): the DID document names the origin in a `LinkedDomains` service, and the origin serves a Domain Linkage Credential signed by the DID. The manifest is signed with an Ed25519 key of the DID. Any DID method whose documents can carry a `LinkedDomains` service and an Ed25519 verification method can be used; the sections at the end cover `did:hedera` and `did:indybesu`.

What a ledger DID adds is a key and a history that the web server does not hold: the DID's controller changes its keys on the ledger, and credentials issued to the DID (in this demo, the seller's registration) stay bound to it when the publisher's hosting changes.

## Terms

- **Entry:** an AI Catalog entry, or an ARD entry, with an identifier of the form `urn:air:<publisher>:<name>[:<kind>]` (ARD Appendix C).
- **Publisher domain:** the `<publisher>` component, as a lowercase A-label. It MUST be a DNS name of at least two labels, not an IP address.
- **Publisher origin:** `https://` followed by the publisher domain, in the origin's ASCII serialization: no port, path, query or trailing slash.
- **Contributor DID:** the manifest's `contributor`, a DID without path, query or fragment.
- **Profile key:** an Ed25519 verification method of the contributor DID that the DID document authorizes under `assertionMethod` (embedded, or referenced into `verificationMethod`), whose `controller` is the contributor DID. A key listed only under `verificationMethod` or `authentication`, or controlled by another DID, is not a profile key. Accepted encodings: `Ed25519VerificationKey2020` and `Multikey` (`publicKeyMultibase`, base58btc with the `ed25519-pub` multicodec prefix), `Ed25519VerificationKey2018` (`publicKeyBase58`), and `JsonWebKey2020` and `JsonWebKey` (`publicKeyJwk`, `kty: OKP`, `crv: Ed25519`, no `d`).

## Requirements on the publisher

1. **The DID names the origin.** The contributor DID's document MUST have a service of type `LinkedDomains` whose `serviceEndpoint` is the publisher origin, either as a string or as one of the strings in `{ "origins": [...] }`.
2. **The origin names the DID.** The publisher origin MUST serve `/.well-known/did-configuration.json` (DIF Well-Known DID Configuration) with `@context` and a `linked_dids` array holding a Domain Linkage Credential of the contributor DID in the JWT form:
   - the protected header holds exactly `alg` (`EdDSA`) and `kid` (the DID URL of a profile key);
   - the payload holds exactly `exp`, `iss`, `nbf`, `sub` and `vc`, with `iss` and `sub` equal to the contributor DID;
   - `vc.type` includes `VerifiableCredential` and `DomainLinkageCredential`; `vc` has `issuanceDate` and `expirationDate`, no `id` and no `proof`; `vc.issuer`, when present, is the contributor DID;
   - `vc.credentialSubject.id` is the contributor DID and `vc.credentialSubject.origin` is the publisher origin.

   The JSON-LD form of the credential is not part of this profile. One configuration MAY link several DIDs.

3. **The contributor signs the manifest.** The manifest's `signature` object MUST have:
   - `signer`: exactly the contributor DID;
   - `profile`: exactly this profile's identifier;
   - `issuedAt`: an RFC 3339 timestamp, and optionally `expiresAt`, later than `issuedAt`;
   - `jws`: a detached compact JWS (RFC 7515 Appendix F, `header..signature`) whose payload is the RFC 8785 (JCS) canonical form of the manifest without `signature.jws` and without a top-level `additionalSignatures`. Members of those names deeper in the manifest, and members unknown to the signer, stay in the payload.

   The protected header MUST hold exactly `alg` (`EdDSA`, RFC 8037), `typ` (`ai-catalog-trust-manifest+jws`) and `kid` (the DID URL of a profile key, `<contributor DID>#<fragment>`). In particular it MUST NOT contain `b64`, `crit`, `jku`, `jwk`, `x5u` or `x5c`.

4. **The manifest names the release.** A manifest signed under this profile MUST have a `subject` that satisfies AI Catalog's Entry Release Coverage for the entry, and its `subject.digest` MUST be present: the profile binds a release by its bytes, not only by a URL whose content can change.

The same profile key MAY sign the Domain Linkage Credential and the manifest.

## Verification

A consumer verifies a manifest under this profile against the entry it came with, in this order, and refuses at the first failure. Comparisons are exact and case-sensitive unless a step says otherwise.

1. Read the publisher domain from the entry's identifier. An identifier without one has no publisher to bind.
2. Select the manifests whose `contributor` is a DID of a method this profile is used with. Each is verified on its own; array order means nothing, and a manifest that fails does not make the entry fail if another one passes (ARD §4.5.1: third-party manifests never count against the publisher).
3. Resolve the contributor DID now, not from a cache. Refuse when it does not resolve (a DID of a method the consumer has no resolver for included), when the DID document metadata says it is deactivated, or when the document's `id` is not the DID.
4. Find the publisher origin among the DID document's `LinkedDomains` origins (requirement 1). A subdomain, another scheme or a port does not match.
5. Fetch `/.well-known/did-configuration.json` from the publisher origin and look for a valid Domain Linkage Credential of the DID (requirement 2): signature with a profile key, `nbf` and `exp` against the current time. A 404 or 410 means the domain does not confirm the DID; any other failure to fetch means the link cannot be confirmed, and the consumer refuses as well.
6. Verify the signature object (requirement 3): `signer`, `profile`, the times (`issuedAt` not in the future, `expiresAt` not reached), the protected header, and the JWS with the key `kid` names.
7. Check Entry Release Coverage with the digest binding (requirement 4), then compare `digest` with the artifact's bytes as fetched from `url`, or with the JCS form of inline `data`.
8. For each entry extension the consumer relies on, check Extension Digest Verification against `subject.extensionDigests`.

A consumer SHOULD allow a small clock skew; the demo allows 60 seconds. Nothing in steps 3 to 7 is cached between verifications: a changed DID document or a removed DID Configuration takes effect at the next one.

A manifest that passes is the publisher's endorsement of that release. What else the manifest says (attestations, provenance) is verified by the rules of each item's own type; in this demo, the registration attestation of [`registration-vp/v1`](../../registration-vp/v1/README.md).

## DID methods

### `did:hedera`

- **Ledger:** the DID document is the result of messages on a Hedera Consensus Service topic (Hiero DID method). Creating the DID and each later update is a transaction paid by an operator account.
- **Profile keys:** resolvers list the root key `#did-root-key`, an Ed25519 key, under `assertionMethod`, so it is a profile key. The demo adds a separate Ed25519 key `#publisher-key` (`Ed25519VerificationKey2020`, under `assertionMethod` and `authentication`) and signs with it, so the root key only manages the DID.
- **Linked Domains:** the demo adds the service `#linked-domains` with the origin as a string endpoint. The key and the service are added with the registrar's `addToDidDocument` operation, one topic message each.
- **Resolution:** any `did:hedera` resolver that reads the topic through a mirror node; the demo uses `@credo-ts/hedera`.

### `did:indybesu`

- **Ledger:** the DID document is stored in the Indy Besu DID registry contract of the network, `did:indybesu:<network>:<account address>`.
- **Profile keys:** the owner key `#KEY-1` is a secp256k1 key (`EcdsaSecp256k1VerificationKey2019`) and cannot be a profile key. The demo adds an Ed25519 key `#publisher-key` (`Ed25519VerificationKey2020`, under `assertionMethod` and `authentication`, with the `https://w3id.org/security/suites/ed25519-2020/v1` context). The fragment is not `#key-1`: two fragments that differ only in case would name two keys that read as one.
- **Linked Domains:** the demo adds the service `#linked-domains` with the origin as a string endpoint. The registry replaces the whole document on an update, so the demo writes the document with the owner key kept first and unchanged, and the new key and service appended.
- **Resolution:** a resolver that reads the registry contract of the network; the demo uses its copy of the Identity Service's Indy Besu module.

## Security considerations

- **Namespace control is not reputation.** Linking a DID to a domain proves that one party controls both, as AI Catalog says of matching the publisher domain: it says nothing about who that party is or whether its claims are accurate. Whoever controls the web server can link a DID of their own. What ties the publisher to an organization in this demo is the registration attestation, which a registrar issued to the publisher's key and which the attacker cannot present.
- **Current state only.** The consumer verifies against the DID document as it resolves now. A key removed from the DID no longer verifies anything signed with it, so after a rotation the publisher signs its manifests and its Domain Linkage Credential again. A deactivated DID signs nothing.
- **Unlinking.** Removing the `LinkedDomains` service or the Domain Linkage Credential ends the binding at the next verification.
- **Fail closed.** A DID that does not resolve, a DID Configuration that cannot be fetched and a signature that cannot be checked are all refusals, never a pass.
- **No profile fallback.** A consumer that does not implement this identifier treats the signature as unverified, as AI Catalog's Profile Selection requires; it does not try another profile.

## References

- ARD v1.0 (2026-12-17): §4.5.1 Contributor Authority Binding, §4.5.2 Verification, Appendix C.
- AI Catalog at [`579333fa`](https://github.com/Agent-Card/ai-catalog/blob/579333fa30f843e7573deab9e2b2aa6b1b28f2a2/specification/ai-catalog.md) (specVersion 0.9): Signature Object, Profile Selection, Signed Payload and JWS Construction, Signature Acceptance and Time, Entry Release Coverage, Extension Digest Verification, The `did:web` Publisher Profile.
- DIF [Well-Known DID Configuration](https://identity.foundation/.well-known/resources/did-configuration/).
- RFC 7515 (JWS), RFC 8037 (EdDSA in JOSE), RFC 8785 (JCS).
