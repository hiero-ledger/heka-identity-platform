# Operations

How to run the A2A real estate demo: on the local Indy Besu node or on Hedera testnet, next to the repository's root stack, and with Heka Wallet on a phone. It also covers the checks that confirm each part works, the failures seen so far, and how to start over. [architecture.md](architecture.md) explains what runs.

All commands run in `demo/a2a-real-estate/`. `yarn` is the release in `.yarn/releases`; without Corepack, run it as `node .yarn/releases/yarn-4.16.0.cjs`.

## Requirements

- Node.js 22 and Docker with Compose v2.
- The repository checked out in full: Compose builds the Identity Service from `heka-identity-service/`, imports the platform realm from `heka-sso-service/keycloak/` and the Indy Besu network from `docker/indy-besu/`.
- For the phone: Heka Wallet (`heka-wallet/`) on a phone on the same network as this computer.
- Optional: an OpenAI API key, or another OpenAI-compatible endpoint, for the chat's language model.

If your shell sets `DOCKER_DEFAULT_PLATFORM` to an architecture other than your machine's, unset it for this stack (`env -u DOCKER_DEFAULT_PLATFORM docker compose …`): building the Identity Service under emulation is slow and can fail.

## Services and ports

| Service                        | Started by          | Port                                                | Setting                                                                                                                           |
| ------------------------------ | ------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Keycloak                       | `docker compose up` | 8080                                                | `KEYCLOAK_PORT`                                                                                                                   |
| Heka Identity Service          | `docker compose up` | 3000 (REST), 3001 and 3002 (DIDComm), 3003 (OID4VC) | `IDENTITY_SERVICE_PORT`, `IDENTITY_SERVICE_DIDCOMM_HTTP_PORT`, `IDENTITY_SERVICE_DIDCOMM_WS_PORT`, `IDENTITY_SERVICE_OID4VC_PORT` |
| Postgres                       | `docker compose up` | none on the host                                    | –                                                                                                                                 |
| Indy Besu node                 | `docker compose up` | 8545                                                | –                                                                                                                                 |
| The sellers' sites (HTTPS)     | `yarn sites`        | 8443                                                | `SITES_PORT`, `SITES_ADDRESS`                                                                                                     |
| ARD registry stand-in          | `yarn registry`     | 4200                                                | `REGISTRY_PORT`                                                                                                                   |
| Seller agents                  | `yarn seller-agent` | 10003–10006                                         | `src/shared/cast.ts`                                                                                                              |
| The user's agent and chat page | `yarn user-agent`   | 4000                                                | `USER_AGENT_PORT`                                                                                                                 |
| The chat page with hot reload  | `yarn web:dev`      | Vite's port (5173)                                  | forwards `/api` to `USER_AGENT_PORT`                                                                                              |

The Identity Service listens on the same ports inside its container as on the host. The URLs it publishes, such as token status lists, then work both from the host and from the service itself, whose verifier reads its own status lists. Keep the two equal if you change the Compose file.

## First run, on Indy Besu

```bash
cp .env.example .env
yarn install
docker compose up -d --build     # Keycloak, Identity Service, Postgres, Indy Besu; the first build takes a while
yarn check:platform              # every party gets a token the Identity Service accepts; the ledger answers
yarn seed                        # DIDs, issuers, registrations, the sellers' sites; prints the mortgage offer
```

`check:platform` prints `RESULT: PASS` when each of the six parties gets a token, the Identity Service accepts it, the ledger node answers, and the Identity Service creates DIDs of the run's method.

`yarn seed` prints each step: the registrar's and the bank's DIDs, the sellers' DIDs, the registrations, each site with its card digest, Sunset Estates' suspension, and last the bank's _Mortgage Pre-Approval_ offer as a QR code and a URL. It keeps what it created in `.seed-state.<CHAIN_NETWORK>.json`, the sellers' DID keys in `.data/<CHAIN_NETWORK>/publishers.db`, and the sites in `static/<CHAIN_NETWORK>/`. A second run reuses the DIDs and the registrations, republishes the sites, and prints a new mortgage offer.

Then start the demo's services, each in its own terminal or in the background:

```bash
yarn sites                       # the sellers' sites
yarn registry                    # the registry stand-in
yarn seller-agent                # the four seller agents, one after another
yarn web:build                   # the chat page, into web/dist
yarn user-agent                  # http://localhost:4000
```

The first start of the seller agents prepares a Heka wallet for each seller, which takes a few seconds per seller. Then open http://localhost:4000, type the task (for example the one in the README's scenario), pick a house and scan the QR code with Heka Wallet (see [With Heka Wallet on a phone](#with-heka-wallet-on-a-phone)). Without a phone, start the user's agent with `SIMULATED_HOLDER=true`: the QR card then also offers to present from an in-process holder, labelled as simulated.

## Live checks

Each check exits non-zero on any difference from what it expects.

| Command                         | Needs                                                    | Checks                                                                                                           |
| ------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `yarn check:platform`           | Compose                                                  | tokens, the Identity Service, the DID methods, and on Indy Besu the node                                         |
| `yarn verify:live`              | seed, sites, registry                                    | searches the registry and verifies every seller from its own catalog: three `VERIFIED`, Sunset Estates `REVOKED` |
| `yarn negotiate:live [listing]` | seed, seller agents                                      | a scripted buyer with the simulated holder closes `mh-101` at 168,000 USD (`mh-102`: 172,000, `rr-201`: 164,000) |
| `yarn chat:live`                | everything, with `SIMULATED_HOLDER=true yarn user-agent` | the whole chat through the API: the verdicts, the three houses, the pick, the agreement at 168,000 USD           |

`yarn test` and `yarn typecheck` need none of this: the tests never touch the network or a ledger.

## Looking at what a seller publishes

The sites answer for `https://<seller>.example` on port 8443 and present the demo's own certificate. curl reaches them the way the demo's fetch does:

```bash
curl --cacert certs/demo-cert.pem --connect-to maple-homes.example:443:127.0.0.1:8443 \
  https://maple-homes.example/.well-known/ai-catalog.json
```

The same works for `/.well-known/agent-card.json`, `/.well-known/did-configuration.json`, `/.well-known/attestations/registration.vp` and `/listings.json`, and for the other sellers. The files are also on disk in `static/<CHAIN_NETWORK>/<domain>/`.

`GET http://localhost:4000/api/audit` lists the user's agent's trust decisions with their evidence.

## On Hedera testnet

Every `did:hedera` write is a transaction paid by an operator account. Use an account of your own from the [Hedera portal](https://portal.hedera.com/): the Identity Service falls back to a built-in operator when none is set, and that account is shared with other projects and their tests.

1. In `.env`, uncomment the Hedera block: `CHAIN_NETWORK=hederaTestnet`, `IDENTITY_SERVICE_DID_METHODS=hedera,key`, your `HEDERA_OPERATOR_ID` and `HEDERA_OPERATOR_KEY`.
2. Recreate the Identity Service so it creates `did:hedera` DIDs: `docker compose up -d heka-identity-service`.
3. Run `yarn check:platform`, `yarn seed` and the services as above.

What it costs: the first seed creates six DIDs, updates the four sellers' DIDs with their key and `LinkedDomains` service, and took about 4 testnet HBAR. The first start of the seller agents creates a DID per seller wallet for every method in `IDENTITY_SERVICE_DID_METHODS`, so with `hedera` in the list that is four more `did:hedera` DIDs. Later runs reuse all of them.

The two ledgers keep separate seed states, keys and sites, so switching `CHAIN_NETWORK` back and forth needs no new seed. With `IDENTITY_SERVICE_DID_METHODS=hedera,indybesu,key`, one Identity Service serves both.

## Next to the root stack

The repository's root Compose stack uses the same host ports by default (8080, 3000–3003, 8545). To run both, move this one in `.env`:

```bash
KEYCLOAK_PORT=8081
IDENTITY_SERVICE_PORT=3100
IDENTITY_SERVICE_DIDCOMM_HTTP_PORT=3101
IDENTITY_SERVICE_DIDCOMM_WS_PORT=3102
IDENTITY_SERVICE_OID4VC_PORT=3103
OIDC_TOKEN_URL=http://localhost:8081/realms/heka-platform/protocol/openid-connect/token
IDENTITY_SERVICE_URL=http://localhost:3100
```

Only one Indy Besu node can hold port 8545: don't run the root stack's node at the same time as this one.

## With Heka Wallet on a phone

The phone has to reach the Identity Service (credential offers, presentation requests) and, on Indy Besu, the ledger node. [Local config for Heka Wallet integration](../../../heka-identity-service/docs/local-config-for-heka-wallet-integration.md) covers building the wallet against a local Identity Service.

1. Use the computer's LAN address (or a tunnel) for everything that talks to the Identity Service, so the address in issued credentials is the one the seller agents expect:

   ```bash
   IDENTITY_SERVICE_APP_ENDPOINT=http://<LAN IP>:3000
   IDENTITY_SERVICE_AGENT_OID4VCI_ENDPOINT=http://<LAN IP>:3003
   IDENTITY_SERVICE_URL=http://<LAN IP>:3000
   ```

   A seller agent accepts a mortgage pre-approval only when its status list is at the origin of `IDENTITY_SERVICE_URL`. With `localhost` there, a credential issued for the LAN address is refused as `foreign-status-list`.

2. Recreate the Identity Service: `docker compose up -d heka-identity-service`.
3. On Indy Besu, build Heka Wallet with `INDY_BESU_RPC_URL=http://<LAN IP>:8545/`, so it resolves the bank's `did:indybesu`. On Hedera the wallet resolves DIDs through the public mirror node.
4. Run `yarn seed` to print a mortgage offer for the new address, and scan it with Heka Wallet.
5. Start the services, open http://localhost:4000 on the computer, and scan the QR code in the chat when the seller agent asks for the pre-approval.

Leave `SIMULATED_HOLDER` off for a run with the phone, so the chat shows nothing simulated. For a recording, also set the pace, so the chat moves at a speed viewers can follow:

- `CHAT_PACE_MS` (for example 1500), for the user's agent: each of its messages shows it typing for that long before the text, and the search and each verification stay pending at least that long, so the verdicts arrive one by one.
- `NEGOTIATION_PACE_MS` (for example 2000), for the user's agent and the seller agents: each side waits that long before each answer, while the timeline shows that side typing, so the negotiation fills the timeline row by row instead of within a second.

The messages, the verdicts and the moves are the same with or without the pace.

## The language model

Without a key, the user's agent reads the task with its rules and speaks in templates. With `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`, default `gpt-4o-mini`, and `OPENAI_BASE_URL`), it asks the model to read the task and to phrase its messages. A reading that fails validation, and a phrasing that drops or adds a number, fall back to the rules and the templates; the flow, the verdicts and the prices are the same either way.

## Known failures

| Symptom                                                                                             | Cause and fix                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yarn seller-agent` stops at a seller's wallet preparation and never goes on                        | The Identity Service hangs on concurrent first preparations of new wallets, holding a database lock. Restart it (`docker compose restart heka-identity-service`) and start the seller agents again; they prepare their wallets one after another. |
| `check:platform`: "the Identity Service creates …, not did:…"                                       | `IDENTITY_SERVICE_DID_METHODS` does not include the method of `CHAIN_NETWORK`. Set it in `.env` and recreate the Identity Service (`docker compose up -d heka-identity-service`).                                                                 |
| `check:platform`: a party "refused", HTTP 401                                                       | The Identity Service does not accept the token: `OIDC_TOKEN_URL` points at another Keycloak, or Keycloak was moved to another port after the Identity Service started. Recreate both with the same `KEYCLOAK_PORT`.                               |
| Token requests fail with HTTP 404 "Cannot POST /realms/heka-platform/protocol/openid-connect/token" | Another server listens on the Keycloak port over IPv6 (React Native's Metro defaults to 8081), and Node resolves `localhost` to `::1` first. Move that server to another port, or use `127.0.0.1` in `OIDC_TOKEN_URL`.                            |
| A change to `keycloak/` has no effect                                                               | Keycloak imports the realm only when it does not exist: `docker compose up -d --force-recreate keycloak-realm keycloak`.                                                                                                                          |
| "no seed state for this CHAIN_NETWORK: run `yarn seed` first"                                       | The user's agent and the live checks read the seed state of the current `CHAIN_NETWORK`. Seed that ledger, or switch back.                                                                                                                        |
| `cannot listen on port …`                                                                           | Another process holds the port, often an older run of the same service. Stop it; the demo exits rather than serve beside it.                                                                                                                      |
| The chat finds no seller agents, or every seller is `UNAVAILABLE`                                   | `yarn sites` is not running. The registry indexes what the sites serve, and crawls them again on a search more than 30 seconds after the last crawl.                                                                                              |
| Every seller is `PUBLISHER_NOT_LINKED`                                                              | The sites or the user's agent run with another `CHAIN_NETWORK` than the seed, or the Indy Besu node was recreated since the seed (see [Starting over](#starting-over)).                                                                           |
| A seller agent's task fails with "no presentation was received in time"                             | Nobody presented within `AGENT_AUTH_TIMEOUT_MS` (three minutes by default). Pick the house again for a new request.                                                                                                                               |
| The presentation is denied with `foreign-status-list`                                               | The credential was issued for another Identity Service address than `IDENTITY_SERVICE_URL`; see [With Heka Wallet on a phone](#with-heka-wallet-on-a-phone).                                                                                      |
| Heka Wallet shows a network error when claiming the offer or answering the request                  | The offer or request names `localhost` or an address the phone cannot reach; set the endpoints above, recreate the Identity Service and run `yarn seed` again for a new offer.                                                                    |
| The verifier's session ends in `Error` with "fetch failed"                                          | The Identity Service cannot read its own status lists: its ports inside the container differ from the published ones, or `IDENTITY_SERVICE_APP_ENDPOINT` names an address the container cannot reach.                                             |
| `INSUFFICIENT_PAYER_BALANCE` on Hedera                                                              | The operator account is out of testnet HBAR; top it up from the Hedera portal.                                                                                                                                                                    |
| `ERR_PACKAGE_PATH_NOT_EXPORTED` for `@verifiables/request-converter`                                | The postinstall patch did not run; run `yarn install` again.                                                                                                                                                                                      |
| A seller agent logs "notification token expired; reconnecting"                                      | Expected: Heka closes the notification socket when the access token expires, and the agent reconnects with a new token.                                                                                                                           |

## Starting over

- **The seed of one ledger:** `yarn seed --reset` issues new DIDs and credentials for the current `CHAIN_NETWORK` and removes that ledger's keys and sites. On Hedera this costs the first seed's HBAR again. The running services pick up the new seed by themselves: the sites serve the files as they are on disk, the registry crawls again, and the agents read the trust anchors from the seed state at each decision.
- **The platform:** `docker compose stop` and `start` keep everything. `docker compose down` removes the containers, and with them the local Indy Besu node's chain, which has no volume: every `did:indybesu` is gone, so run `yarn seed --reset` on Indy Besu afterwards. `docker compose down -v` also removes the Identity Service's database and with it every Heka wallet: run `yarn seed --reset` for each ledger you use.
- **The chat:** restarting the user's agent clears the chat sessions and the audit log.
