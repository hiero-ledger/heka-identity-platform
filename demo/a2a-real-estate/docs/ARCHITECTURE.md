# Architecture

How the pieces fit, and which properties must survive any change. Read [GOAL.md](GOAL.md) first
for why this exists.

## Cast

Four parties, mirroring a real supply relationship.

| Party                                | Identity                      | Role                                                                                                                         |
| ------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **TrustCo**                          | `did:hedera` (seeded)         | Certification body. Issues Resource Passports and the officer role credential; owns the status list                          |
| **Acme** (`acme-invoices.example`)   | one `did:hedera` per resource | Genuine publisher of two independent resources: an A2A agent and an MCP server                                               |
| **Pro** (`acme-invoices-ai.example`) | its own `did:hedera`          | Lookalike publisher. Spec-valid catalog, plausible domain, and a **genuine** TrustCo credential that belongs to Acme's agent |
| **Operator**                         | wallet holder binding         | The human. Holds a Finance Data Officer credential                                                                           |

Acme's two resources are deliberately modelled as **independent**: separately listed, separately
attested, separately revocable. That is what makes per-resource granularity demonstrable.

## Components

```
                    ┌──────────────────────┐
                    │  Heka Identity Svc   │  issuer · verifier · status lists
                    └──────────┬───────────┘
                               │ OID4VCI / OID4VP / status list
        ┌──────────────────────┼───────────────────────┬─────────────────┐
        │                      │                       │                 │
┌───────┴───────┐   ┌──────────┴────────┐   ┌──────────┴──────┐   ┌──────┴──────┐
│ Publisher     │   │ Acme Invoice      │   │ Authorization   │   │  TrustCo    │
│ sites         │   │ Agent (A2A)       │   │ Server          │   │  Console    │
│ src/sites.ts  │   │ src/agent         │   │ src/mcp/auth-*  │   │ src/console │
└───────┬───────┘   └──────────┬────────┘   └────────┬────────┘   └─────────────┘
        │ catalogs             │ A2A                 │ OAuth 2.1
        │ cards                │                     │
        │ attestations         │            ┌────────┴────────┐
        │                      │            │ Acme Invoice    │
        │                      │            │ Data (MCP RS)   │
        │                      │            │ src/mcp/server  │
        │                      │            └────────┬────────┘
        └──────────┬───────────┴──────────────────────┘
                   │
          ┌────────┴─────────┐
          │   Trust Lens     │  src/web  — the orchestrator
          │  ┌────────────┐  │
          │  │ src/core   │  │  verification engine + audit log
          │  └────────────┘  │
          └────────┬─────────┘
                   │ allowlisted API — a view, decides nothing
          ┌────────┴─────────┐
          │   Acme portal    │  src/acme-portal — the agent vendor's site
          └──────────────────┘
```

The Acme portal (`src/acme-portal`, port 4500) is the agent vendor's site for an A2A engagement:
Engage and Tasks → Open in the Trust Lens open it in a new tab. It is a front end only — see
[The portal is a view](#the-portal-is-a-view).

The agent also serves its own read-only page on the A2A port (`src/agent/server-view.ts`,
`src/agent/public/`): a journal (`src/agent/journal.ts`) and a state index (`src/agent/state.ts`)
fed by the executor — the relying party's record, separate from the Trust Lens audit.

`src/core` is deliberately dependency-light: it decides verdicts and knows nothing about Credo,
Express or Heka. External capabilities (DID resolution, SD-JWT verification, HTTP) are injected,
which is what makes the whole decision table unit-testable without a network.

## The trust chain

Each layer is digest-bound to the one below, so nothing can be swapped after attestation:

```
ai-catalog.json
  └─ entry.trustManifest.attestations[].digest  ──►  the hosted SD-JWT bytes
                                                        └─ resource_card_digest  ──►  the served card
                                                        └─ resource_did          ──►  must equal trustManifest.identity
                                                        └─ operator.domain       ──►  must equal URN FQDN and serving domain
                                                        └─ credentialStatus      ──►  live status list
```

`yarn seed` builds this bottom-up: cards first, then passports pinning the cards, then catalogs
pinning the passports.

## Verification procedure

`src/core/verify.ts`, in order, short-circuiting on the first failure:

1. URN publisher FQDN equals the domain the catalog was served from
2. `trustManifest.identity` resolves (did:hedera)
3. attestation fetched, digest matches, SD-JWT signature and validity window verified
4. issuer is in this relying party's trusted list
5. subject binding · operator domain · resource card digest
6. status list — is the credential revoked right now

Verdicts: `VERIFIED`, `NO_ATTESTATION`, `UNTRUSTED_ISSUER`, `SUBJECT_MISMATCH`,
`OPERATOR_DOMAIN_MISMATCH`, `DIGEST_MISMATCH`, `EXPIRED`, `REVOKED`, `NO_STATUS` (no status pointer: a credential that cannot be revoked is not relied on).

The lookalike fails at **step 5**, having passed 1–4. That is the demo's central point: signature,
issuer trust, domain anchoring and digests all hold. Only the subject binding separates them.

## Authorization paths

Both paths gate on the **same** Finance Data Officer credential, through different mechanisms.

**A2A** (`src/agent`) — the agent creates a verification session, returns `auth-required` carrying
the OID4VP request in `message.metadata[<extension URI>]`, forwards each session state as a
`working` update, and resumes when the session reaches `ResponseVerified` and the status check
passes. `completed` and `failed` carry what was verified. Only `authorizationRequest` is the
spec's; `authorizationStatus` and `authorizationResult` are demo additions under the same key
(`src/agent/extension.ts`), built by `src/shared/authorization-result.ts` and carried in-band
because the client never reads the verifier's session.

**MCP** (`src/mcp`) — the resource server speaks Streamable HTTP (`POST /mcp`, the SDK server,
stateless) behind a scope guard: `initialize`, `tools/list` and unscoped tools pass anonymously; a
scoped `tools/call` answers `401` (then `403 insufficient_scope` once a token exists but lacks the
scope), naming the scope in `WWW-Authenticate`. The Trust Lens is the SDK client with an
`OAuthClientProvider` (`src/web/oauth-provider.ts`): the SDK walks RFC 9728 → RFC 8414 →
authorization with PKCE and an RFC 8707 resource indicator (the endpoint, `…/mcp`), and where a
browser would be redirected the provider performs the GET itself — the AS runs an OID4VP
presentation instead of a login form, then mints a ~5 minute JWT carrying the verified role,
audience-bound to that endpoint. The client connects to the `transport.url` of the **verified**
card, and every call re-verifies the entry (`src/web/mcp-path.ts`): a revoked passport refuses the
next call. The chat (`src/web/chat.ts`) is a manual tool loop over the same client: the model's
tool requests come back to the Trust Lens, a 401/403 pauses the conversation for the person, and
the grant retries the same request. The AS's poll answers mirror the same demo additions
(`session` while pending, `presentation` on a grant or a denial). The Trust Lens folds both paths
into one view (`src/web/presentation.ts`), decides the presentation's source (wallet, QR,
simulated — the relying party cannot tell), and records the presentation with every completion,
grant and denial in the audit. The AS answers `403` only for a decision about the presented
credential; Heka being unreachable is `503`, and the step-up stays pending. In the audit an outage
(publisher, AS, agent) is `engagement_refused · UNAVAILABLE` and a 401/403 challenge is
`authorization · step-up required` — `denial` is kept for a refused credential.

### The portal is a view

The person watches and approves an A2A engagement on the **Acme portal**, the agent vendor's site,
which looks like a different company's product on purpose. It decides nothing. Its server serves
the page and forwards an allowlist of six Trust Lens routes (`src/acme-portal/proxy.ts`): engage,
the task, its send-to-wallet and simulate actions, the wallet status and the read-only config that
names the trusted issuers. The Trust Lens stays the A2A client, re-verifies at every engagement,
checks the presented credential and writes the audit; the orchestrator's audit, wallet linking,
verification, MCP and chat are unreachable through the portal. A real vendor site would not proxy
into its customer's orchestrator — this is a demo simplification, said here and on the page
(_Engaged by Trust Lens · verified by Trust Lens at …_), and no invariant depends on it. The
authorization model both front ends read (`src/web/public/auth-model.js`) is shared; the markup
and styles are not.

On the A2A side the Trust Lens builds its client from the card it has just verified, so the task
goes to the URL in those bytes; a completed task can be continued in its context (**Run again in
this context**, on the portal), which the agent may have authorized already.

The MCP server and client know nothing about verifiable credentials. That is the point: the
composition needs no bespoke wire format, so an ordinary MCP client still works.

## Invariants

Break these and the demo stops being an argument. If a change appears to require it, the change
is wrong.

1. **Verification runs in the orchestrator, never in the registry.** ARD §7.2 assigns trust
   evaluation to the consumer, and relying parties choose their own anchors.
2. **No verdict may depend on registry-held data.** Every input is re-fetched from the publisher.
   This is what makes the registry replaceable — and why running without one costs nothing.
3. **Relevance is never trust.** Wherever a score is shown, the ARD wording travels with it.
4. **The relying party checks revocation — of the credential that was presented.** Heka's verifier
   does not consult the status list and does not constrain the issuer. Any new protocol path must
   evaluate the presented credential itself (`src/shared/presented-credential.ts`), or its kill
   switch is decorative.
5. **Fail closed.** Unreadable status list, unresolvable DID, unreachable card → refuse. A refusal
   is a trust decision and gets an audit entry.
6. **Refusals are auditable.** Engaging a non-VERIFIED resource is refused _and recorded_, not
   silently dropped.
7. **Simulation is labelled.** The in-process holder is an affordance for development; who
   presented a credential is exactly what the demo is about, so it says so in the UI and the audit.

## Layout

```
src/
  core/         verdicts, digests, status lists, audit — no I/O frameworks, fully unit-tested
  web/          Trust Lens: discovery, verification, A2A task tracking, MCP client (SDK) and OAuth provider, the MCP path and its gate, the chat loop, static UI (ui.js and app.css are shared with the console; ui.js and auth-model.js with the portal)
  agent/        Acme Invoice Agent (A2A + In-Task Auth); journal.ts, state.ts, server-view.ts and public/ for its server view
  mcp/          MCP resource server (Streamable HTTP) and the OAuth 2.1 authorization server
  console/      TrustCo Console
  acme-portal/  Acme portal — the agent vendor's site for an A2A engagement; a front end over an allowlist of Trust Lens routes
  shared/       Heka client, Credo holder/verifier agents, simulated wallet, demo cast
  seed/         seed state and card/catalog builders
  scripts/      de-risking and live-verification scripts
static/         generated publisher content (committed so the repo is browsable)
spec/           pinned upstream specs and ADRs
docs/           this documentation
```

## Where decisions are written down

- [ADR-001](../spec/ADR-001-field-decisions.md) — pinned ARD version, field names, why the VC
  attestation profile is a _proposal_, why revocation is app-layer
- [ADR-002](../spec/ADR-002-registry-integration.md) — registry integration, what blocks it, and
  the fallback the demo ships on
- [REVOCATION-AUDIT](REVOCATION-AUDIT.md) — what the revocation audit found, what was fixed, what
  was accepted
- Commit messages carry the reasoning for individual changes; `git log` on this directory is a
  usable narrative.
