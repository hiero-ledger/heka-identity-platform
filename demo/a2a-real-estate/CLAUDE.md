# Working on the A2A real estate demo

Orientation for an agent picking this up. Humans should start with [README.md](README.md).
[docs/architecture.md](docs/architecture.md) has the design, the verdict table and a map of the
code; [docs/operations.md](docs/operations.md) has the run order, the live checks and the known
failures.

## What this is

A demo arguing that decentralized identity closes two trust gaps in multi-agent ecosystems:
verifying _who published_ a discovered agent, and tying a sensitive step of an agent interaction
to _a verified person_. It is a demonstration, not a product — but the trust model is real and
must stay correct.

## Invariants

These carry the argument. If a change seems to require breaking one, the change is wrong — say so
rather than working around it.

1. **Verification runs in the consumer, never in the registry.** ARD assigns trust evaluation to
   the consumer, and relying parties choose their own trust anchors.
2. **No verdict may depend on registry-held data.** Only what the publisher signed counts, and
   every signed reference (agent card, attestation, DID Configuration) is fetched and checked
   against its digest or signature, so an entry from a registry verifies like the publisher's own.
3. **Relevance is never trust.** A registry's score only ranks results (ARD: it "MUST NOT be
   interpreted as a trust, compliance, or safety judgment"): the agent verifies every entry
   whatever its score, and no verdict reads it.
4. **Revocation is checked on the credential that was presented.** For SD-JWT VCs Heka's verifier
   checks the token status list; it does not constrain the issuer or the type, so the relying party
   checks those and requires a status pointer at the issuer's service. A new protocol path that
   skips the status check has a decorative kill switch.
5. **Fail closed** — unreadable status list, unresolvable DID, unreachable card all mean refuse.
6. **Refusals are recorded**, not silently dropped.
7. **Simulation is labelled.** Who presented a credential is the subject of the demo.

## Conventions

- **English** throughout — code, comments, docs, commit messages. The demo is intended for
  open-source publication under Heka.
- **`src/core` stays dependency-light.** No Credo, no Express, no Heka client. External
  capabilities are injected, which is what keeps every verdict unit-testable without a network.
- **Comments explain _why_.** The what is in the code. Non-obvious constraints — a spec
  requirement, an upstream quirk, a deliberate trade-off — belong in a comment.
- **Tests are the verdict table.** Adding a verdict means adding its case in
  `src/core/__tests__/verify.test.ts`, and its row in docs/architecture.md.
- **Identifiers are versioned documents.** The URIs in `src/core/profiles.ts` and
  `AUTHORIZATION_PROGRESS_KEY` name the documents in `profiles/` and `extensions/`, which state the
  requirements the code implements. Keep each document and its code in step. A change to the
  requirements gets a new version (a new identifier and folder), never an edit of a published one.
- **Docs describe the current state**: no history, no phase or plan references, no credit lines.
- **Fixtures come from the live service.** Prefer real captures over invented ones
  (`yarn capture:presentation`).
- **Credo is pinned to Heka Wallet's version** (0.7.4). Do not float these versions; a mismatch
  breaks interoperability in ways that take long to find.
- **A2A is 1.x**, as in `demo/a2a-oid4vp`. The extension URI is the published one
  (`https://github.com/a2aproject/experimental-ext-oid4vp-auth/tree/main/v1`).

## Before claiming something works

`yarn typecheck` and `yarn test` both have to pass. Do not add a `// @ts-expect-error` to make
them quiet. `yarn test` is necessary and not sufficient — run the services and the live checks for
anything that touches the network.

State what you ran and what it printed. If something is unverified, say which part.

## Environment

- Tests never need the network or a ledger. Unset `HEDERA_*` and `OPERATOR_*` in the shell before
  running anything that could create DIDs.
- **Ledgers:** `CHAIN_NETWORK=indybesu|hederaTestnet` (src/shared/chain-network.ts, src/shared/ledger.ts);
  the default is the local Indy Besu node of the demo's Compose. Every `did:hedera` write is paid by
  the operator account, and the Identity Service's built-in one is shared: use your own, and create
  DIDs only when a step needs them. `src/vendor/indy-besu` is a copy of the Identity Service's
  module; keep it to the changes its README lists, so it can be synced again.
- **The sellers' sites** are `https://<seller>.example` with no port, as the publisher profile
  requires. One local HTTPS server serves them on `SITES_PORT` (8443); the demo's own fetch
  (src/shared/sites-fetch.ts) connects those names to it and trusts only the certificate in
  `certs/`. Never disable TLS verification process-wide instead. `yarn seed` writes the sites per
  ledger to `static/<CHAIN_NETWORK>/`, and `yarn sites` serves the one of its `CHAIN_NETWORK`.
- **Seller agents' wallets:** the first start of a seller agent prepares its Heka wallet, which
  creates a DID for every method in the Identity Service's `DID_METHODS`: with `hedera` in the list,
  that is a Hedera write per seller. The agents start one after another; concurrent first
  preparations left the Identity Service hanging until it was restarted.
- **Heka authentication:** no static tokens. Each party fetches its own short-lived token
  (src/shared/heka-auth.ts) and acts in its own wallet; never use the shared demo tenant
  (`GET /demo/token`) for a party.
- The Askar store must not be in-memory: a pooled in-memory SQLite connection loses its schema.
  `src/shared/askar-store.ts` uses a per-process temp file instead.
- `scripts/patch-esm-exports.mjs` runs on postinstall and adds a missing `default` export to
  `@verifiables/request-converter`, which Credo 0.7 needs under tsx. Nothing starts without it.
