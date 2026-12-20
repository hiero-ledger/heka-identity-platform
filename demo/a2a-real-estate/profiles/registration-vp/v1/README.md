# Registration presentation attestation type, version 1

|                |                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Identifier     | `https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/profiles/registration-vp/v1` |
| Kind           | AI Catalog attestation `type`                                                                                       |
| Used with      | manifests signed under [DID + Linked Domains, v1](../../did-linked-domains/v1/README.md)                            |
| Defined by     | the A2A real estate demo of Heka Identity Platform                                                                  |
| Implementation | [`src/core/verify.ts`](../../../src/core/verify.ts), steps 10 to 14                                                 |

The requirements of this version do not change; a different set gets a new identifier. The key words MUST, MUST NOT, SHOULD and MAY are to be read as described in RFC 2119 and RFC 8174.

## Purpose

A publisher's signed manifest proves that the DID which controls the publisher's domain endorses a release. It does not say who that is. This attestation type carries a credential from a third party, a registrar, issued to the publisher's DID key, and presents it so that it counts for one entry and one release only.

In the demo the registrar is Real Estate Registry and the publishers are the seller agencies; the registrar can suspend a registration at any time.

## The credential

The registration is an SD-JWT VC (IETF SD-JWT-based Verifiable Credentials) issued by the registrar.

| Claim                                                   | Requirement                                                                                                                                                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vct`                                                   | MUST be `urn:heka:real-estate:registered-seller:v1`.                                                                                                                                                                  |
| `iss`                                                   | The registrar's DID. The issuer signature verifies with a key of that DID.                                                                                                                                            |
| `cnf`                                                   | MUST bind the credential to a profile key of the publisher's DID (as defined by the publisher profile): `cnf.kid` as a DID URL of that DID, or a key (`cnf.jwk`, or `cnf.kid` as a `did:jwk`) equal to a profile key. |
| `sub`                                                   | MAY be present; when it is, it MUST be the publisher's DID.                                                                                                                                                           |
| `status`                                                | MUST carry a `status_list` (`idx`, `uri`) of the IETF Token Status List: a registration that cannot be suspended is not accepted.                                                                                     |
| `legal_name`, `registration_number`, `registered_since` | The registration itself. The demo issues them as plain claims: the attestation is public.                                                                                                                             |

## The attestation object

In the manifest's `attestations` array (AI Catalog Attestation Object):

- `type`: exactly this identifier.
- `uri`: an `https` URL of the presentation; the demo publishes it at `/.well-known/attestations/registration.vp` on the publisher origin.
- `digest`: MUST be present, in AI Catalog's Digest Format (`sha256`, `sha384` or `sha512`, a colon and the lowercase hex digest) over the exact bytes served at `uri`; the demo publishes `sha256`. The manifest's signature covers it, so the publisher endorses exactly this presentation.
- `size`: OPTIONAL; the number of bytes. A consumer refuses a larger response.
- `description`: OPTIONAL, for people.

## The presentation

The document at `uri` is the compact SD-JWT presentation of the credential (issuer-signed JWT, disclosures, key-binding JWT), in UTF-8; surrounding whitespace is ignored.

The key-binding JWT MUST be present, signed with the `cnf` key, with:

- `aud`: the entry's `identifier`;
- `nonce`: the entry's `digest`, the digest of the release the manifest signs;
- `iat` and `sd_hash`, as SD-JWT requires.

A publisher presents its registration again whenever the release changes. It holds the credential, so this needs nothing from the registrar.

## Verification

A consumer verifies the attestation after the manifest has passed the publisher profile, so the contributor DID's document is at hand. It refuses at the first failure.

1. Find the attestation of this type. Its `digest` MUST be present and use a supported algorithm, and its `uri` MUST be an `https` URL.
2. Fetch `uri`. Refuse a response larger than `size`, and bytes that do not match `digest`.
3. Verify the SD-JWT presentation: the issuer signature with the issuer DID's key, the validity window, and the key-binding JWT with the `cnf` key, including `sd_hash`. A presentation without a key-binding JWT, or with an empty `aud` or `nonce`, is refused before any library is asked: some verifiers skip the key-binding signature when no nonce is expected. `vct` MUST be the one above.
4. The holder: the `cnf` key is a profile key of the contributor DID, `sub` (when present) is the contributor DID, `aud` is the entry's identifier and `nonce` is the entry's digest.
5. The issuer: `iss` is one of the registrars the consumer trusts. The consumer chooses them; nothing in the entry, the registry or the publisher's site can add one.
6. The status: read the status list entry now, from the list at `status.status_list.uri`, verified with the issuer's key. A non-zero entry means the registration is suspended. A list that cannot be fetched or verified is a refusal too, never a pass. The result is not cached.

What each step guards against:

| Step | A presentation that fails it                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------- |
| 2    | was changed after the publisher signed the manifest                                                                  |
| 3    | was not issued by the issuer it names, or was not presented by the key holder                                        |
| 4    | belongs to another publisher (another key), or was presented for another entry (`aud`) or an older release (`nonce`) |
| 5    | comes from a registrar this consumer does not rely on                                                                |
| 6    | was suspended by its registrar                                                                                       |

## Security considerations

- **The registrar is the consumer's trust anchor.** The publisher profile proves control of a domain and a key; this attestation says who controls them, as far as the consumer trusts the registrar to have checked.
- **Suspension is live.** The registrar suspends a registration in its token status list, and it takes effect at the next verification. A consumer that caches verdicts keeps trusting a suspended publisher for as long as it caches.
- **Public data.** The presentation is published on the publisher's site. A registrar that issues claims a publisher does not want public SHOULD make them selectively disclosable, and the publisher then discloses only what consumers need.

## References

- AI Catalog at [`579333fa`](https://github.com/Agent-Card/ai-catalog/blob/579333fa30f843e7573deab9e2b2aa6b1b28f2a2/specification/ai-catalog.md): Attestation Object, Verifying Attestations, Digest Format, Safe Fetching.
- IETF OAuth working group: Selective Disclosure for JWTs (SD-JWT), SD-JWT-based Verifiable Credentials (SD-JWT VC), Token Status List.
