# AI + Identity: verified discovery and VC-based authorization for A2A

A demo of decentralized identity closing two trust gaps between AI agents of different organizations: knowing who published an agent found in a discovery registry, and tying a sensitive step of an agent conversation to a verified person. In one line: _before you use a resource, verify it; before it serves you, it verifies you._

The use case is buying a house. The user's agent searches an [ARD](https://github.com/ards-project/ard-spec) registry for real estate sellers' agents and verifies each one's [AI Catalog](https://github.com/Agent-Card/ai-catalog) entry against a registrar it trusts. It then negotiates the price with the chosen seller's agent over [A2A](https://a2a-protocol.org/). Before the seller's agent names a price, it asks for proof of a mortgage pre-approval: the task pauses with the [OID4VP In-Task Authorization extension](https://github.com/a2aproject/experimental-ext-oid4vp-auth), and the buyer presents the credential from Heka Wallet.

Heka Identity Platform issues and verifies the credentials. The parties' DIDs live on Hedera testnet (`did:hedera`) or on a local Indy Besu network (`did:indybesu`).

## What it shows

**Who published this agent?** A registry's search result is only a claim. The user's agent verifies every catalog entry itself, and only what the publisher signed counts:

- the seller's DID and its domain name each other (DIF Linked Domains, both directions);
- the seller's DID signed the entry's trust manifest, which pins the agent card, the listings URL and the registration;
- the registration is a credential from Real Estate Registry, bound to the seller's key, presented for this entry and this release of the agent card, and not suspended.

A seller that fails any check is refused with its reason, and its houses are never shown.

**Who is on the other side?** The seller's agent negotiates only with a buyer whose mortgage is pre-approved. It asks for the pre-approval in the middle of the A2A task, and the buyer presents it from Heka Wallet, disclosing which bank pre-approved the mortgage and until when. The amount stays undisclosed.

## The scenario

1. The buyer writes the task: _Find a house currently for sale with 2 floors, at least 75 square meters each. Negotiate the price: target budget 150K$, max acceptable price 175K$._
2. The agent reads the criteria and searches the registry. Four sellers' agents match.
3. It verifies each entry. Maple Homes, Riverside Realty and City Lofts are **VERIFIED**. Sunset Estates is **REVOKED**: the registrar has suspended its registration. Each verdict opens onto the checks behind it.
4. It reads the verified sellers' listings and keeps the houses that fit: `mh-101` and `mh-102` of Maple Homes and `rr-201` of Riverside Realty. Every other house shows why it does not fit.
5. The buyer picks `mh-101`, asking 189,000 USD. The agent verifies Maple Homes once more and opens the negotiation at 140,000 USD.
6. Maple Homes' agent asks for the mortgage pre-approval. The chat shows a QR code; the buyer scans it with Heka Wallet and presents the credential Harbor Bank issued. The seller's agent checks the lender, the disclosed claims and the revocation status.
7. The agents negotiate: the seller counters 182,000, 175,000 and a final 168,000; the buyer offers 148,000, then 156,000, and accepts 168,000.
8. The buyer prepares the agreement, or negotiates another house. Another Maple Homes house needs no second pre-approval: it is remembered for the conversation.

The flow is deterministic, so every run gives the same verdicts and prices. A language model, if configured, only reads the task and phrases the agent's messages.

## What is not built

- A real registry: a stand-in crawls the four sellers' sites and ranks by word overlap.
- Public sites: the sellers' `.example` domains are served locally, and the demo's own fetch reaches them.
- A real agreement: "Prepare the agreement" shows a draft; nothing is signed, sent or paid.
- Authentication of A2A clients: a seller's agent remembers the pre-approval for the conversation's context id.

[docs/architecture.md](docs/architecture.md) lists every limitation.

## Run it

Requires Node.js 22, Docker with Compose v2, and this repository checked out in full. On the local Indy Besu network:

```bash
cd demo/a2a-real-estate
cp .env.example .env
yarn install
docker compose up -d --build     # Keycloak, Heka Identity Service, Postgres, Indy Besu
yarn check:platform              # RESULT: PASS
yarn seed                        # DIDs, credentials, the sellers' sites; prints the buyer's mortgage offer
yarn sites                       # each in its own terminal, or in the background
yarn registry
yarn seller-agent
yarn web:build
yarn user-agent                  # http://localhost:4000
```

Scan the mortgage offer `yarn seed` printed with Heka Wallet, open http://localhost:4000, type the task of [the scenario](#the-scenario), and scan the QR code when the seller's agent asks. Without a phone, run `SIMULATED_HOLDER=true yarn user-agent`: the QR card then offers a development holder, labelled as simulated wherever it appears.

[docs/operations.md](docs/operations.md) covers Hedera testnet, the phone's network settings, running beside the repository's root stack, the live checks and the failures seen so far.

## Documentation

- [docs/architecture.md](docs/architecture.md): the cast, what each party publishes and signs, the 14 checks and their verdicts, the authorization and the negotiation, the specifications, the design decisions and the limitations.
- [docs/operations.md](docs/operations.md): running, checking, troubleshooting and starting over.
- The demo's own definitions, at the identifiers its code uses:
  - [profiles/did-linked-domains/v1](profiles/did-linked-domains/v1/README.md): the "DID + Linked Domains" publisher profile for AI Catalog trust manifests;
  - [profiles/registration-vp/v1](profiles/registration-vp/v1/README.md): the registration presentation attestation type;
  - [extensions/listings/v1](extensions/listings/v1/README.md): the catalog entry extension for a seller's listings;
  - [extensions/authorization-progress/v1](extensions/authorization-progress/v1/README.md): the progress and result of an in-task authorization.
- [CLAUDE.md](CLAUDE.md): orientation for coding agents.

## Development

```bash
yarn typecheck       # the agents and the page
yarn test            # no network, no ledger
yarn format          # Prettier
yarn web:dev         # the page with hot reload, forwarding /api to the running user's agent
```

## Disclaimer

The code is for demonstration. It shows how Heka Identity Platform can verify who published an agent and authorize a step of an A2A task with a verifiable presentation, and it is not hardened for production use.

Treat every agent outside your direct control as untrusted, and everything it sends as untrusted input: agent cards, catalog entries, listings, messages, artifacts and task states. This demo verifies what it relies on and never lets a language model decide anything. A model that phrases text built from such data can still be steered by it, so validate and constrain anything a model produces from external input.

The presentation uses OID4VP's `direct_post` response mode, which is exposed to session fixation ([OID4VP 1.0, Session Fixation](https://openid.net/specs/openid-4-verifiable-presentations-1_0.html#name-session-fixation)). A deployment needs an additional mechanism against it, and needs to authenticate the A2A clients an authorization is granted to.

## License

Apache-2.0
