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

- `src/core` — the verification engine for catalog entries: domain binding, DID resolution,
  attestation digest and signature, trusted issuers, subject and card binding, and the token
  status list, each with its own verdict.
- `src/seller-agent` — an A2A 1.x agent whose sensitive step pauses in `auth-required` with an
  OID4VP request, verified by Heka Identity Service.
- `src/user-agent` — the user's agent: discovery and verification of catalog entries, the A2A
  client side (task tracking, the simulated holder) and the LLM adapter, with an API but no page
  yet.
- `src/seed.ts`, `src/sites.ts` — publisher identities, credentials and catalogs, served over HTTPS.

The cast, the catalog format (ARD v1.0 / AI Catalog), the negotiation and the chat page are being
reworked for the flow above.

## Development

Requires Node.js 22 and the Yarn release in `.yarn/releases`.

```bash
yarn install
yarn typecheck
yarn test
```

## License

Apache-2.0
