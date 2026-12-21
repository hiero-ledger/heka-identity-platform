# Architecture

How the A2A real estate demo is built: who takes part, what each party publishes and signs, how the user's agent decides whom to trust, how a seller's agent decides whom to negotiate with, and where the demo stops short of a real deployment. [README.md](../README.md) tells the story; [operations.md](operations.md) explains how to run it.

## The cast

| Party                                                     | Role                                                                                                                                 | Identity                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Real Estate Registry                                      | Registrar. Issues a _Registered Real Estate Seller_ credential to each seller, and can suspend it.                                   | A DID in its own Heka wallet; an OIDC client of the platform.                                                 |
| Harbor Bank                                               | Lender. Issues the buyer's _Mortgage Pre-Approval_.                                                                                  | A DID in its own Heka wallet; an OIDC client.                                                                 |
| Maple Homes, Riverside Realty, City Lofts, Sunset Estates | Sellers. Each publishes a site, a catalog entry for its sales agent, and runs that agent. Sunset Estates' registration is suspended. | A publisher DID held in the demo's own key store; a separate Heka wallet that verifies buyers' presentations. |
| The buyer                                                 | The person in the chat. Holds the mortgage pre-approval in Heka Wallet.                                                              | Heka Wallet's holder key.                                                                                     |
| The user's agent                                          | The buyer's agent: searches, verifies, filters, negotiates.                                                                          | None of its own: it is the relying party of the sellers' entries and the A2A client of their agents.          |
| The registry                                              | A stand-in for an ARD registry: crawls the sellers' sites and answers searches by relevance.                                         | None: trust-neutral by design.                                                                                |

The names, domains, listings and agent ports are in [`src/shared/cast.ts`](../src/shared/cast.ts). The domains are reserved `.example` names (RFC 2606).

## Components

| Component                        | Command                                    | Port         | Code                                                                                           |
| -------------------------------- | ------------------------------------------ | ------------ | ---------------------------------------------------------------------------------------------- |
| Keycloak with a client per party | `docker compose up`                        | 8080         | [`keycloak/`](../keycloak), [`docker-compose.yml`](../docker-compose.yml)                      |
| Heka Identity Service, Postgres  | `docker compose up`                        | 3000–3003    | `heka-identity-service/` in this repository                                                    |
| Indy Besu node                   | `docker compose up`                        | 8545         | `docker/indy-besu/` in this repository                                                         |
| Seed                             | `yarn seed`                                | –            | [`src/seed.ts`](../src/seed.ts), [`src/seed/`](../src/seed)                                    |
| The sellers' sites               | `yarn sites`                               | 8443 (HTTPS) | [`src/sites.ts`](../src/sites.ts)                                                              |
| ARD registry stand-in            | `yarn registry`                            | 4200         | [`src/registry.ts`](../src/registry.ts), [`src/registry/search.ts`](../src/registry/search.ts) |
| Four seller agents (A2A)         | `yarn seller-agent`                        | 10003–10006  | [`src/seller-agent/`](../src/seller-agent)                                                     |
| The user's agent and chat page   | `yarn user-agent` (after `yarn web:build`) | 4000         | [`src/user-agent/`](../src/user-agent), [`web/`](../web)                                       |

Every Node process reads the same `.env`, and `CHAIN_NETWORK` picks the ledger for all of them: `indybesu` (default) or `hederaTestnet` ([`src/shared/ledger.ts`](../src/shared/ledger.ts)).

### Where the code is

- [`src/core`](../src/core): the trust core, with no Credo, Express or Heka client. External capabilities are injected, so every verdict is unit-tested without a network.
  - `verify.ts`: the verification engine; `trust-manifest.ts`, `domain-linkage.ts`, `did-document.ts`: the publisher profile; `jcs.ts`, `digest.ts`, `jws.ts`, `sd-jwt.ts`: the primitives; `profiles.ts`: the demo's identifiers; `audit.ts`, `types.ts`.
- [`src/shared`](../src/shared): what several processes use.
  - The cast and content: `cast.ts`, `listings.ts`, `seller-card.ts`, `negotiation.ts`, `mortgage-offer.ts`.
  - The network: `sites-fetch.ts` (the demo's fetch), `publisher-catalog.ts` (a publisher's own entries).
  - Heka: `heka-auth.ts` (tokens per party), `identity-service.ts` (the REST client).
  - Ledgers and DIDs: `chain-network.ts`, `ledger.ts`, `publisher-did.ts`.
  - Credo: `holder.ts`, `credential-verifier.ts` (cryptography for the engine), `simulated-wallet.ts`.
  - The relying party of the mortgage: `presented-credential.ts`, `authorization-result.ts`.
  - A2A: `a2a.ts`, `oid4vp-extension.ts`.
  - Recordings: `pace.ts` (the agents' optional pace).
- [`src/seed.ts`](../src/seed.ts), [`src/seed/`](../src/seed): `publication.ts` builds what a seller publishes; `state.ts` keeps the seed state per ledger.
- [`src/seller-agent/`](../src/seller-agent): `executor.ts` (the A2A agent), `terms.ts` (the sellers' private floors), `index.ts`.
- [`src/user-agent/`](../src/user-agent): `server.ts` (HTTP API and server-sent events), `chat/session.ts` (the chat flow), `chat/events.ts` (the event protocol the page renders), `criteria.ts`, `negotiator.ts`, `narrator.ts`, `llm.ts`, `a2a-client.ts`, `registry-client.ts`.
- [`web/`](../web): the chat page, React and Vite.
- [`src/scripts/`](../src/scripts): `check:platform`, `verify:live`, `negotiate:live`, `chat:live`, `capture:presentation`.
- [`src/vendor/indy-besu`](../src/vendor/indy-besu), [`vendor/indy-besu-vdr-pkg`](../vendor/indy-besu-vdr-pkg): a copy of the Identity Service's Indy Besu module and its VDR package.

## The flow

```mermaid
sequenceDiagram
    autonumber
    actor Buyer
    participant UA as User's agent
    participant Reg as Registry
    participant Site as Seller's site
    participant Ledger
    participant Heka as Heka Identity Service
    participant SA as Seller agent
    participant Wallet as Heka Wallet

    Buyer->>UA: task: 2 floors of at least 75 m², target 150K, limit 175K
    UA->>Reg: POST /search
    Reg-->>UA: ranked results, without trust manifests
    loop every result
        UA->>Site: /.well-known/ai-catalog.json and ard.json (the publisher's own entry)
        UA->>Ledger: resolve the seller's DID
        UA->>Site: DID Configuration, agent card, registration presentation
        UA->>Heka: the registrar's token status list
        UA->>Site: listings, from the signed URL (verified sellers only)
    end
    UA-->>Buyer: verdicts, and the houses that fit
    Buyer->>UA: pick a house
    UA->>UA: verify that seller again
    UA->>SA: A2A message stream: open at 140,000 USD
    SA->>Heka: verification session with a DCQL query
    SA-->>UA: auth-required, with the OID4VP request
    UA-->>Buyer: QR code
    Buyer->>Wallet: scan and consent
    Wallet->>Heka: fetch the request, present the pre-approval
    Heka-->>SA: session verified (WebSocket notification)
    SA->>SA: lender, type, disclosed claims, status pointer
    loop until a deal
        SA-->>UA: input-required: counter
        UA->>SA: offer or accept
    end
    SA-->>UA: completed, with the agreement artifact
    UA-->>Buyer: agreed price
```

## What a seller publishes

`yarn seed` builds everything below once per ledger ([`src/seed.ts`](../src/seed.ts)); re-running it republishes with the same DIDs and credentials.

1. **A DID** on the ledger, created and held by the seller in the demo's own key store (`.data/<network>/publishers.db`). The Identity Service has no call that signs arbitrary bytes, so the seller's signing key cannot live in a Heka wallet. Besides the ledger's own key, the DID gets an Ed25519 key `#publisher-key` under `assertionMethod` and a `LinkedDomains` service `#linked-domains` naming `https://<seller>.example`.
2. **A registration:** the registrar issues the _Registered Real Estate Seller_ SD-JWT VC (`vct` `urn:heka:real-estate:registered-seller:v1`) with `sub` the seller's DID, the seller claims it over OID4VCI with `#publisher-key` as the proof key, and Heka binds it to that key (`cnf.kid`). Heka gives it an entry in a token status list. Sunset Estates' registration is then revoked through its issuance session.
3. **A site** at `https://<seller>.example`:

   | Path                                                    | Content                                                                                                |
   | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
   | `/.well-known/agent-card.json`                          | The A2A agent card, declaring the OID4VP In-Task Authorization extension.                              |
   | `/listings.json`                                        | The listings document ([`extensions/listings/v1`](../extensions/listings/v1/README.md)).               |
   | `/.well-known/did-configuration.json`                   | The Domain Linkage Credential, signed with `#publisher-key`.                                           |
   | `/.well-known/attestations/registration.vp`             | The registration, presented for this entry and this release.                                           |
   | `/.well-known/ai-catalog.json`, `/.well-known/ard.json` | The same catalog at both names ARD consumers read: one entry, with the seller's signed trust manifest. |

The order is fixed by what signs what. The entry pins the agent card's bytes by digest. The registration is presented with a key-binding JWT whose `aud` is the entry's identifier (`urn:air:<seller>.example:house-sales:agent`) and whose `nonce` is the card's digest. The trust manifest then pins the presentation's digest and the listings extension, and the seller signs it under the [DID + Linked Domains profile](../profiles/did-linked-domains/v1/README.md).

```mermaid
flowchart LR
    entry["Catalog entry<br/>urn:air:maple-homes.example:house-sales:agent"]
    manifest["Trust manifest<br/>contributor: the seller's DID"]
    did["Seller's DID<br/>on the ledger"]
    origin["https://maple-homes.example"]
    card["Agent card bytes"]
    listings["Listings URL"]
    vp["Registration presentation"]
    registrar["Registrar's DID"]
    status["Token status list<br/>on the Identity Service"]

    entry -->|trustManifests| manifest
    manifest -->|signed with #publisher-key| did
    did -->|LinkedDomains| origin
    origin -->|Domain Linkage Credential| did
    manifest -->|subject.digest| card
    manifest -->|extensionDigests| listings
    manifest -->|attestation digest| vp
    vp -->|cnf: bound to #publisher-key| did
    vp -->|aud and nonce: this entry, this release| entry
    vp -->|issued by| registrar
    vp -->|status| status
```

The bank's mortgage pre-approval (`vct` `urn:heka:real-estate:mortgage-pre-approval:v1`) has every claim selectively disclosable: `pre_approved`, `lender`, `valid_until`, `max_loan_amount`, `currency`. `yarn seed` prints its offer for Heka Wallet.

## Verifying a seller

The user's agent searches the registry, then reads the authoritative entry behind each result from the publisher itself: both well-known documents of the domain the identifier names, matched by identifier and version ([`src/shared/publisher-catalog.ts`](../src/shared/publisher-catalog.ts)). ARD lets search results leave out trust manifests, and the stand-in registry does. Even if it did not, the result would verify the same way, because only what the publisher signed counts.

The engine ([`src/core/verify.ts`](../src/core/verify.ts)) runs 14 checks in order and stops at the first failure. Steps 3 to 9 are the [publisher profile](../profiles/did-linked-domains/v1/README.md), steps 10 to 14 the [registration attestation](../profiles/registration-vp/v1/README.md). Every refusal names its verdict and records each check that ran, which the chat shows in the verification card's evidence drawer and the audit log keeps.

| #   | Check                       | What it establishes                                                                              | Verdict when it fails                                                   |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 1   | `publisher-identifier`      | The identifier is `urn:air:<domain>:…`, so there is a publisher to bind.                         | `NO_PUBLISHER_MANIFEST`                                                 |
| 2   | `publisher-manifest`        | A manifest's contributor is a DID of a method the profile covers (`did:hedera`, `did:indybesu`). | `NO_PUBLISHER_MANIFEST`                                                 |
| 3   | `did-resolution`            | The DID resolves now, is not deactivated, and the document is its own.                           | `PUBLISHER_NOT_LINKED`                                                  |
| 4   | `linked-domain`             | The DID's `LinkedDomains` service names `https://<domain>` exactly.                              | `PUBLISHER_NOT_LINKED`                                                  |
| 5   | `domain-linkage`            | The domain's DID Configuration holds a valid Domain Linkage Credential from the DID.             | `PUBLISHER_NOT_LINKED`; `UNAVAILABLE` if it cannot be fetched           |
| 6   | `manifest-signature`        | The contributor signed the manifest under the profile.                                           | `SIGNATURE_INVALID`                                                     |
| 7   | `release-coverage`          | The signed subject is this entry and this release, bound by digest.                              | `RELEASE_NOT_COVERED`                                                   |
| 8   | `artifact-digest`           | The agent card's bytes match the signed digest.                                                  | `DIGEST_MISMATCH`; `UNAVAILABLE` if it cannot be fetched                |
| 9   | `extension-digests`         | The listings extension is signed and matches its digest.                                         | `RELEASE_NOT_COVERED` if not signed; `DIGEST_MISMATCH`                  |
| 10  | `attestation`               | The registration presentation is there and matches its signed digest.                            | `ATTESTATION_INVALID`; `DIGEST_MISMATCH`; `UNAVAILABLE`                 |
| 11  | `registration-presentation` | Issuer signature, validity and key-binding JWT verify; the `vct` is the registration's.          | `ATTESTATION_INVALID`                                                   |
| 12  | `holder-binding`            | Bound to the seller's key, presented for this entry (`aud`) and this release (`nonce`).          | `SUBJECT_MISMATCH`                                                      |
| 13  | `trusted-issuer`            | The issuer is a registrar this agent trusts.                                                     | `UNTRUSTED_ISSUER`                                                      |
| 14  | `registration-status`       | The registration's token status list entry is still 0, read now.                                 | `REVOKED`; `STATUS_UNAVAILABLE`; `ATTESTATION_INVALID` without a status |

`VERIFIED` is the twelfth verdict. When an entry has several manifests from supported DIDs, each is checked on its own; the entry is verified when one passes, and otherwise reports the manifest that got furthest. Nothing is cached, DID resolution included: the agent verifies every entry for every chat, and verifies the picked seller once more before it negotiates, so a suspension or a changed card counts at once.

With the demo's seed, Maple Homes, Riverside Realty and City Lofts are `VERIFIED` and Sunset Estates is `REVOKED`. A verified seller's listings URL comes from the authenticated extension value, and the A2A client connects to the agent card whose bytes the digest matched, never to a URL from the registry.

## Filtering the listings

The task is read into four numbers once ([`src/user-agent/criteria.ts`](../src/user-agent/criteria.ts)): a minimum number of floors, a minimum area per floor, a target price and a limit. A listing fits when it has at least that many floors, every floor is at least that large, and its asking price is at most 125% of the limit: a house further above the limit is too far off for a negotiation to close. Each listing that does not fit shows the first reason.

For the example task (two floors of at least 75 m², target 150,000 USD, limit 175,000 USD, so an asking price of at most 218,750 USD), the three houses that fit are `mh-101` and `mh-102` of Maple Homes and `rr-201` of Riverside Realty.

## The mortgage pre-approval

A seller agent negotiates only with a buyer who shows a mortgage pre-approval, asked for with the [OID4VP In-Task Authorization extension](https://github.com/a2aproject/experimental-ext-oid4vp-auth) of A2A ([`src/seller-agent/executor.ts`](../src/seller-agent/executor.ts)).

1. The buyer's agent opens a task with an `open` move and declares the extension in the `A2A-Extensions` header. A client that does not declare it is rejected at once, rather than left waiting for a presentation it could never ask for.
2. The seller agent creates a verification session in its own Heka wallet with a DCQL query (OID4VP 1.0) for the bank's `vct`, asking to disclose `lender` and `valid_until`. The type says it is a pre-approval, so no claim has to; the loan amount is never asked for.
3. The task moves to `auth-required`. The status message carries `authorizationRequest` (`client_id`, `request_uri`) under the extension's key, and what is asked under the demo's [authorization progress key](../extensions/authorization-progress/v1/README.md). The chat shows it as a QR code.
4. Heka Wallet fetches the request and presents. Heka's verifier checks the issuer signature, the key binding and the nonce, and the credential's token status list: a revoked credential ends the session in `Error`. The seller agent follows the session over Heka's WebSocket notifications, and asks Heka directly every few seconds in case a notification is lost.
5. Heka does not decide whose credentials this seller accepts. On `ResponseVerified` the seller agent decides, against the presented token itself ([`src/shared/presented-credential.ts`](../src/shared/presented-credential.ts)). Each refusal has its own reason:

   | Refusal               | Decided by       | When                                                                    |
   | --------------------- | ---------------- | ----------------------------------------------------------------------- |
   | `revoked`             | Heka's verifier  | the credential's token status list entry is set                         |
   | `status-unavailable`  | Heka's verifier  | the status list could not be read                                       |
   | `not-verified`        | Heka's verifier  | the presentation was rejected for another reason, or never verified     |
   | `malformed`           | the seller agent | not exactly one decodable presentation                                  |
   | `wrong-type`          | the seller agent | the `vct` is not the mortgage pre-approval                              |
   | `untrusted-issuer`    | the seller agent | the issuer is not the bank this seller trusts                           |
   | `wrong-claim`         | the seller agent | `valid_until` is not disclosed as a date                                |
   | `expired`             | the seller agent | `valid_until` has passed                                                |
   | `no-status`           | the seller agent | the credential has no status pointer, so it could never be revoked      |
   | `foreign-status-list` | the seller agent | the status list is not on the Identity Service the seller verifies with |

   Nobody presenting before the agent's own deadline (`AGENT_AUTH_TIMEOUT_MS`, three minutes by default) is a denial as well.

6. An accepted presentation authorizes the A2A context: later tasks in the same `contextId`, such as negotiating another house of the same seller, start at once. A denial fails the task, with the reason under the progress key.

## The negotiation

One A2A task per house ([`src/shared/negotiation.ts`](../src/shared/negotiation.ts)). Every turn carries one data part of media type `application/vnd.heka-demo.negotiation+json` with a move, beside a text part for people.

| Turn   | Move                                            | A2A                        |
| ------ | ----------------------------------------------- | -------------------------- |
| buyer  | `open {listingId, amount}`                      | starts the task            |
| seller | the mortgage pre-approval, once per context     | `auth-required`            |
| seller | `counter {amount, round, final}`                | `input-required`           |
| buyer  | `offer {amount}` or `accept {amount}`           | a message on the same task |
| seller | the agreement, as an artifact named `agreement` | `completed`                |
| buyer  | walks away                                      | `tasks/cancel`             |

Both strategies are deterministic, so a run can be repeated:

- **Seller:** a deal when the offer meets the last counter or comes within one step of it; otherwise a counter one step lower, never below the floor. The counter at the floor is final. Floors and steps are private to the seller agents ([`src/seller-agent/terms.ts`](../src/seller-agent/terms.ts)).
- **Buyer:** accept a counter at or below the target, or within the next raise, or a final counter within the limit; otherwise raise by one step, up to the limit; walk away when the limit is reached or a final counter is above it. The demo's buyer opens at 140,000 USD and raises by 8,000 USD.

| House    | Asking  | Floor (private) | Seller's counters                 | Deal    |
| -------- | ------- | --------------- | --------------------------------- | ------- |
| `mh-101` | 189,000 | 168,000         | 182,000, 175,000, 168,000 (final) | 168,000 |
| `mh-102` | 199,000 | 172,000         | 190,000, 181,000, 172,000 (final) | 172,000 |
| `rr-201` | 182,000 | 163,000         | 176,000, 170,000, 164,000         | 164,000 |

## The chat

The user's agent runs one deterministic flow per chat ([`src/user-agent/chat/session.ts`](../src/user-agent/chat/session.ts)): task, criteria, search, verification of each entry, listings, the user's pick, negotiation with the QR card when the seller asks, the agreement, then "prepare the agreement" or "negotiate another house". The page follows the session as server-sent events (`GET /api/sessions/:id/events`) and renders each event kind as a card ([`src/user-agent/chat/events.ts`](../src/user-agent/chat/events.ts)).

A language model is optional. When configured, it may do two things only: read the task into criteria, where its answer must pass validation and the rule-based reader is the fallback; and phrase the agent's messages, where it must keep every number and add none, with templates as the fallback ([`src/user-agent/narrator.ts`](../src/user-agent/narrator.ts)). The order of the scenes, the verdicts, the filter and every price come from code.

Every trust decision goes to an in-memory audit log (`GET /api/audit`): each verification with its evidence, each refused engagement, each authorization request, presentation and denial. A presentation from the simulated holder is labelled as simulated in the chat and in the audit.

## Identity and authentication on the platform

Each party that acts in the Identity Service (the registrar, the bank and the four seller agents) is a confidential OIDC client of the platform's Keycloak and fetches its own short-lived token with the client credentials grant ([`src/shared/heka-auth.ts`](../src/shared/heka-auth.ts)). The token's subject gives each party its own Heka wallet, as separate organizations would have. The clients and their development secrets are in [`keycloak/demo-realm.json`](../keycloak/demo-realm.json); the realm is the platform's own, with the demo's clients added.

## Specifications

| Specification                                    | Version                                                                                                                                                                              | Used for                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Agentic Resource Discovery (ARD)                 | v1.0, 2026-12-17                                                                                                                                                                     | identifiers (Appendix C), publisher binding (§4.5.1), discovery (§5.1), `POST /search` (§5.3.2) |
| AI Catalog                                       | commit [`579333fa`](https://github.com/Agent-Card/ai-catalog/blob/579333fa30f843e7573deab9e2b2aa6b1b28f2a2/specification/ai-catalog.md), specVersion 0.9 (the version ARD v1.0 pins) | entries, trust manifests, signatures, release coverage, extension digests                       |
| A2A protocol                                     | 1.0, through `@a2a-js/sdk` 1.3                                                                                                                                                       | agent cards, tasks, streaming, extensions                                                       |
| OID4VP In-Task Authorization extension for A2A   | [v1](https://github.com/a2aproject/experimental-ext-oid4vp-auth/tree/main/v1)                                                                                                        | the `auth-required` request                                                                     |
| OpenID for Verifiable Presentations              | 1.0, with DCQL                                                                                                                                                                       | the mortgage request, through Heka's verifier                                                   |
| OpenID for Verifiable Credential Issuance        | as Heka implements it                                                                                                                                                                | issuing the registrations and the mortgage                                                      |
| SD-JWT, SD-JWT VC, Token Status List             | IETF OAuth working group                                                                                                                                                             | both credentials, revocation                                                                    |
| DIF Well-Known DID Configuration                 | current                                                                                                                                                                              | the DID–domain link                                                                             |
| RFC 8785 (JCS), RFC 7515 (JWS), RFC 8037 (EdDSA) | –                                                                                                                                                                                    | signatures and digests                                                                          |
| `did:hedera`, `did:indybesu`                     | –                                                                                                                                                                                    | the parties' DIDs                                                                               |

Credo is pinned to 0.7.4, the version Heka Wallet uses.

## Design decisions

- **Verification runs in the consumer.** ARD leaves trust evaluation to consumers, and relying parties choose their own trust anchors. The registry ranks by relevance only, and its results carry no trust manifests; the user's agent reads the publisher's own entry and verifies it.
- **Only what the publisher signed counts.** Every signed reference (agent card, listings URL, registration presentation, DID Configuration) is fetched and checked against its digest or signature. An entry copied by a registry verifies exactly like the publisher's own, and one that a registry changed fails.
- **A ledger DID linked to the domain, not `did:web`.** The seller's identity is a `did:hedera` or `did:indybesu` DID with DIF Linked Domains in both directions, signing under the demo's [DID + Linked Domains profile](../profiles/did-linked-domains/v1/README.md). The key and its history live on a ledger, and the registration credential stays bound to the DID when the hosting changes. The same design works on both ledgers; `CHAIN_NETWORK` switches between them.
- **The seller holds its own key.** The Identity Service cannot sign arbitrary bytes, so the publisher DIDs live in the demo's own Credo store. Each seller agent still has a Heka wallet, as the verifier of buyers' presentations.
- **The registration is presented, not just linked.** The registrar's credential is bound to the seller's key and presented for one entry and one release (`aud`, `nonce`), so it cannot be copied into another seller's entry or replayed for an older card ([registration-vp/v1](../profiles/registration-vp/v1/README.md)).
- **Suspension is a status list entry.** The registrar revokes through Heka's token status lists; consumers read the list at every verification.
- **Minimal disclosure.** The seller agent asks with DCQL for the bank's pre-approval, disclosing only by whom and until when. The amount stays with the buyer.
- **In-band progress under its own key.** The extension's key carries only what the extension defines; the demo's additions travel under [`authorization-progress/v1`](../extensions/authorization-progress/v1/README.md), so the client never fetches the request itself.
- **A deterministic flow.** The trust decisions, the filter and the prices are code; a language model only reads the task and phrases messages, so a run can be repeated and a model cannot talk the agent into anything.
- **Identifiers are versioned paths in this repository.** AI Catalog asks for an absolute URI under the author's control for an independently defined profile and recommends a versioned HTTPS URL to a readable definition; the profile documents sit at those paths.

## Known limitations

- **An A2A context id works as a bearer secret.** A seller agent remembers an authorization per `contextId` and does not authenticate its clients, so whoever knows an authorized context id skips the mortgage check. The ids are random and the demo has one buyer; a deployment would bind the authorization to an authenticated client.
- **Wallet preparation in parallel can hang the Identity Service.** Concurrent first preparations of new Heka wallets left some hanging, holding a PostgreSQL advisory lock until the Identity Service restarted. The seller agents therefore start one after another.
- **`request_uri` carries a deep link.** The extension defines `request_uri` as a URI from which the OID4VP request is retrieved, but its own example puts an `openid4vp://` authorization request URL there. The demo follows the example and passes Heka's deep link, which the QR code and Heka Wallet use as is.
- **The registry is a stand-in.** It crawls the four known sites, scores each entry by the share of the query's words it has and how prominently it has them (its name counts most, then its description, tags, capabilities and sample queries; each seller describes its agent in its own words), and does not federate. It is deliberately trust-neutral.
- **The sellers' sites are local.** The `.example` names resolve nowhere: one HTTPS server on port 8443 serves all four sites, and the demo's own fetch connects those names to it and trusts only the demo's certificate ([`src/shared/sites-fetch.ts`](../src/shared/sites-fetch.ts)). The published artifacts name the origins without a port, as a deployment would.
- **The seller agents speak plain HTTP** and do not authenticate clients. Their signed cards name `localhost`, but like the registry and the user's agent they listen on all interfaces; only the sites listen on `127.0.0.1` by default.
- **Trust anchors come from the seed.** The user's agent trusts the registrar DID, and the seller agents trust the bank DID, that `yarn seed` created; a deployment would configure them.
- **The listings document is not signed**, only its URL ([listings/v1](../extensions/listings/v1/README.md)).
- **The audit log and the chat sessions are in memory**; restarting the user's agent clears them.
- **"Prepare the agreement" shows a draft card**; nothing is signed or sent.
- **A development holder exists.** With `SIMULATED_HOLDER=true` the QR card offers an in-process holder that presents its own pre-approval; it is labelled as simulated wherever it appears.
- **Credo 0.7.4 skips the key-binding signature when no nonce is expected.** The demo's adapter refuses a presentation whose key-binding JWT has no `aud` or `nonce` before Credo sees it ([`src/shared/credential-verifier.ts`](../src/shared/credential-verifier.ts)).
