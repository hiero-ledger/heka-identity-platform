# AI + Identity: verified discovery and VC-based authorization for A2A

A demo of decentralized identity closing two trust gaps of cross-organizational multi-agent
ecosystems: knowing who published an agent found in a discovery registry, and tying a sensitive
step of an agent interaction to a verified person. In one line: _before you use a resource,
verify it; before it serves you, it verifies you._

The use case is buying a house. The user's agent searches an [ARD](https://github.com/ards-project/ard-spec)
registry for real estate seller agents and verifies the attestation in each AI Catalog entry
against trust anchors of its own choice. It then negotiates the price with the chosen seller's
agent over [A2A](https://a2a-protocol.org/). When the seller's agent asks for proof of a mortgage
pre-approval, the task pauses with the
[OID4VP In-Task Authorization extension](https://github.com/a2aproject/experimental-ext-oid4vp-auth),
and the user presents the credential from Heka Wallet.

## Status

Work in progress. What runs today:

- `src/core` — the verification engine for ARD v1.0 / AI Catalog 0.9 entries. An entry is
  verified when the seller's DID and the publisher domain link to each other (DIF Linked Domains),
  the seller signed the entry's trust manifest (detached JWS over JCS), the signed digests cover
  the agent card and the listings URL, and the manifest carries the seller's presentation of a
  live registration from a trusted registrar. Each refusal has its own verdict and evidence. The
  profile and attestation identifiers are in `src/core/profiles.ts`.
- `src/seller-agent` — one A2A 1.x agent per seller, each verifying in its own Heka wallet. It
  pauses the task in `auth-required` with a DCQL request for the buyer's mortgage pre-approval
  (lender, validity, never the amount), then negotiates the price over `input-required` turns and
  completes with the agreement as an artifact. `yarn negotiate:live` runs a scripted buyer against it.
- `src/user-agent` and `web/` — the user's agent and its chat page (React + Vite). The chat is a
  fixed flow: the user's task is read into criteria, the agent searches the registry, verifies each
  entry against the registrar it trusts, reads the verified sellers' signed listings URLs and keeps
  the houses that fit, and the user picks one. The agent then negotiates over A2A
  (`src/user-agent/negotiator.ts`); when the seller agent asks for the mortgage pre-approval, the
  request appears in the chat as a QR code for Heka Wallet. A language model, if configured
  (`OPENAI_API_KEY`), only reads the task (validated, with rules as the fallback) and phrases the
  messages (every number kept, templates as the fallback). `yarn chat:live` runs the whole chat at
  the API level.
- `src/seed.ts`, `src/sites.ts`, `src/registry.ts` — the cast (src/shared/cast.ts): Real Estate Registry
  registers four sellers, Harbor Bank pre-approves the buyer's mortgage. Each seller has a DID, a
  site with its agent card, listings, DID Configuration and registration presentation, and a
  catalog entry with its signed trust manifest; Sunset Estates' registration is suspended. A
  stand-in ARD registry crawls the sites and answers `POST /search` by relevance only.
  `yarn verify:live` searches the registry, verifies every seller from its own catalog, and checks
  the verdicts.
- `src/shared/ledger.ts`, `src/shared/publisher-did.ts` — the DIDs on Hedera testnet or a local Indy
  Besu node (`CHAIN_NETWORK`). A seller's DID carries a signing key and a `LinkedDomains` service
  naming its origin.
- `src/shared/heka-auth.ts` — every party (registrar, bank, seller agents) is a client of the
  platform's OIDC provider with its own Heka wallet.

## Development

Requires Node.js 22, the Yarn release in `.yarn/releases` and Docker.

```bash
yarn install
yarn typecheck
yarn test
```

The platform runs in Docker: Keycloak with the platform realm plus a client per party
([`keycloak/`](keycloak/)), Heka Identity Service, and for `CHAIN_NETWORK=indybesu` a local Indy Besu
node.

```bash
cp .env.example .env    # CHAIN_NETWORK and, for Indy Besu, IDENTITY_SERVICE_DID_METHODS=indybesu,key
docker compose up -d --build                      # Hedera testnet
docker compose --profile indybesu up -d --build   # or the local Indy Besu node
yarn check:platform     # every party gets a token the Identity Service accepts; the ledger answers
yarn seed               # DIDs, credentials and the sellers' sites; prints the buyer's mortgage offer
yarn sites              # the sellers' sites on SITES_PORT (8443)
yarn registry           # the ARD registry stand-in on REGISTRY_PORT (4200)
yarn verify:live        # three sellers VERIFIED, the suspended one REVOKED
yarn seller-agent       # the seller agents on 10003-10006
yarn negotiate:live     # a scripted buyer (simulated holder) closes mh-101 at 168,000 USD
yarn web:build          # the chat page, into web/dist
yarn user-agent         # the user's agent and its page on USER_AGENT_PORT (http://localhost:4000)
```

Open http://localhost:4000, give the agent the task, pick a house, and scan the QR code with Heka
Wallet (the mortgage offer `yarn seed` printed puts the pre-approval in it).

`SIMULATED_HOLDER=true yarn user-agent` adds "Present with the simulated holder (development)" to the
QR card; a presentation from it is labelled as simulated in the chat and in the audit
(`GET /api/audit`). `yarn chat:live` needs it: it drives a new chat through the API from the task to
the agreement at 168,000 USD. `yarn web:dev` serves the page with hot reload on Vite's port and
forwards `/api` to the running user agent.

`IDENTITY_SERVICE_DID_METHODS=hedera,indybesu,key` with the `indybesu` profile serves both ledgers from
one Identity Service; the seed state and the sites are kept per `CHAIN_NETWORK`.

The root Compose project uses the same host ports (8080, 3000–3003, 8545). Run one of the two, or move
this one with `KEYCLOAK_PORT` and `IDENTITY_SERVICE_PORT`, `IDENTITY_SERVICE_DIDCOMM_HTTP_PORT`,
`IDENTITY_SERVICE_DIDCOMM_WS_PORT`, `IDENTITY_SERVICE_OID4VC_PORT`, and point `OIDC_TOKEN_URL` and
`IDENTITY_SERVICE_URL` at them.

## License

Apache-2.0
