# Setup and Configuration

## Setup locally

### Prerequisites

- **Node.js** — version that supports Corepack (Node 22 LTS recommended).
- **Yarn 4** via Corepack — this project pins `yarn@4.16.0` in `package.json`. Enable Corepack so the correct Yarn version is used automatically:

  ```bash
  corepack enable
  corepack prepare yarn@4.16.0 --activate
  ```

  Without this, the system Yarn 1.x may run instead and produce unexpected lockfile behavior.

- **PostgreSQL** — local instance or Docker (instructions below).
- **Docker** (optional, for the Postgres container or running the service in Docker).

> First `yarn install` pulls Credo, AnonCreds, and native ledger SDKs. Expect 5–10 minutes and ~1 GB on disk.

### Step-by-step

1. **Clone the repository:**

   ```bash
   git clone https://github.com/hiero-ledger/heka-identity-platform.git
   cd heka-identity-platform/heka-identity-service
   ```

2. **Install dependencies:**

   ```bash
   yarn install
   ```

3. **Create a local environment file:**

   ```bash
   cp .env.example .env
   ```

   The service automatically loads `.env` on startup. All environment variables documented in [Environment Variables](#environment-variables) can be set here.

4. **Start PostgreSQL.** The simplest option for local development:

   ```bash
   docker run --name heka-identity-service-postgres \
     -e POSTGRES_DB=heka-identity-service \
     -e POSTGRES_USER=heka \
     -e POSTGRES_PASSWORD=heka1 \
     -p 5432:5432 -d postgres
   ```

   These match the service defaults — no env vars needed. To use a different host / port / credentials, see [Persistence](#persistence).

5. **Run migrations:**

   ```bash
   yarn migration:up
   ```

   See [Migrations](#migrations) for further commands.

6. **Start the service:**

   ```bash
   yarn start
   ```

7. **Verify.** Open <http://localhost:3000/docs> — you should see the Swagger UI listing the API. The health endpoint at <http://localhost:3000/health> returns a JSON status if the agent and database are reachable.

### Troubleshooting installation

**`node-gyp` build failures with Python 3.12.** Python 3.12 removed `distutils`, which `node-gyp` depends on. Two options:

```bash
# Option 1 (recommended): install setuptools to restore distutils
pip install setuptools

# Option 2: pin to Python 3.11 for this install
npm install --python=python3.11
```

## Persistence

For application state, this backend uses MikroORM with PostgreSQL. To start a Postgres container compatible with the defaults:

```bash
docker run --name heka-identity-service-postgres \
  -e POSTGRES_DB=heka-identity-service \
  -e POSTGRES_USER=heka \
  -e POSTGRES_PASSWORD=heka1 \
  -p 5432:5432 -d postgres
```

Override connection details via the `MIKRO_ORM_*` and `WALLET_POSTGRES_*` variables documented in [Persistence (PostgreSQL)](#persistence-postgresql).

In addition to the application database, the Identity Service stores agent wallets in PostgreSQL (via Askar). By default, the same Postgres instance is reused, but `WALLET_POSTGRES_*` may point at a separate cluster.

## Migrations

Database schema is managed via migrations stored in `./migrations`. Run `yarn migration:up` before the first start and after pulling changes that include new migrations.

```bash
# Migrate database to the latest version
yarn migration:up

# Show migration:up help
yarn migration:up -- -h

# Down migrations are not currently supported
yarn migration:down

# List applied migrations
yarn migration:list

# List pending migrations
yarn migration:pending

# Generate a new migration as a diff between current DB and updated model
yarn migration:create

# Drop schema and the migrations table
yarn schema:drop -- --drop-migrations-table -r
```

## Build the app

For local development, the service runs directly via `ts-node` — no build step is needed before `yarn start`. The compiled output (`dist/`) is used by Docker images and production deployments.

To produce the build output:

```bash
yarn build
```

## Docker

`docker-compose.yml` in this directory runs the identity service and its Postgres on their own; the OIDC provider (and anything else) is expected on the host and reached through `host.docker.internal`. Values come from this directory's `.env`, under the same names `yarn start` uses, and default to the dev Keycloak of the root project. One difference from `yarn start`: a URL the service itself calls must not say `localhost`, which inside the container is the container. Leave `OIDC_JWKS_URI` and `DEMO_TOKEN_URL` unset to get the compose file's `host.docker.internal` defaults, or set them to `http://host.docker.internal:8080/...` yourself; the browser-facing `OIDC_ISSUER_URL` stays on `localhost`.

The image does not contain your `.env` (`.dockerignore` keeps it out of the build context, so no secret is baked into `heka-identity-service:latest`); inside the container only the variables of the compose file's `environment` block are set. A variable the compose file does not pass, for example `HEDERA_OPERATOR_ID` / `HEDERA_OPERATOR_KEY` or the `INDY_*` endorser values, falls back to the service default. To use your own value in the container, add the variable to the `environment` block (`HEDERA_OPERATOR_KEY: ${HEDERA_OPERATOR_KEY:-}` reads it from `.env` for substitution).

The compose file holds no database password: set `MIKRO_ORM_PASSWORD` in `.env`, or Compose refuses to start. Postgres takes it when it first creates the database, and the service uses it for the app data and the wallets alike; after changing it, recreate the `postgres` container. Postgres is published on `127.0.0.1:5432` only, so a host-run `yarn start` can use it but other devices on the network cannot.

To build the image and run it:

```shell
docker compose up -d --build
```

To run the image named by `IMAGE` in `.env` without building:

```shell
docker compose up -d
```

To run the whole platform, Keycloak included, use the Compose project at the repository root instead (`docker-compose.yml` and `.env.example` there). The two scopes share host ports, so run one or the other. For just the dev Keycloak next to a host-run identity service: at the repository root copy `.env.example` to `.env` once (Compose validates every variable of the file, even for one service; the defaults are enough for Keycloak alone), then `docker compose --profile keycloak up -d keycloak`.

## Run the app

```bash
# Run in development mode
yarn start

# Run in development mode, watch for changes and automatically restart
yarn watch

# Run in debug mode
yarn debug
```

The service binds to the ports listed under [HTTP server (Express)](#http-server-express) and [Agent transports](#agent-transports). To expose a local instance to a mobile wallet on a different device, see [Local Configuration for Heka Wallet Integration](local-config-for-heka-wallet-integration.md).

## Test the app

```bash
yarn test
```

## Local Indy-Besu network

`did:indybesu` needs an Indy-Besu network. There is no public one; for development and for the Indy-Besu e2e tests, the root Compose project runs a single node under the `indybesu` profile. Its genesis makes the account of the dev endorser key a Trustee. See [docker/indy-besu](../../docker/indy-besu/README.md) for the network contents, wallet access and reset.

1. Add `indybesu` to the enabled DID methods:
   - When running in docker, set `IDENTITY_SERVICE_DID_METHODS=indy,key,hedera,indybesu` in the repository root `.env`.
   - When running service standalone, set `DID_METHODS=indy,key,hedera,indybesu` in `heka-identity-service/.env`.
2. Start the network with the stack from the repository root:
   ```sh
   docker compose --profile keycloak --profile indybesu up -d --build
   ```
   Or the node alone: `docker compose --profile indybesu up -d indy-besu`.

- `INDY_BESU_NODE_ADDRESS=http://localhost:8545`, `INDY_BESU_CHAIN_ID=1337` and `INDY_BESU_NETWORK=testnet` are the defaults for a host-run service; the Compose service uses `http://indy-besu:8545`.
- Gas is free on this network and every account may send transactions, so the DIDs' own accounts send their updates and deactivations without funds.
- Run the Indy-Besu e2e tests, which are skipped unless `DID_METHODS` contains `indybesu`: `DID_METHODS=indy,key,hedera,indybesu yarn vitest run test/dids.e2e.test.ts test/openid4vc-issuance-session.test.ts`.

## CORS Configuration

Cross-Origin Resource Sharing (CORS) controls which browser origins are permitted to call the Heka Identity Service API.
CORS is **enabled by default** (with `Access-Control-Allow-Origin: *`) so that the Web UI works out of the box in local setups. Disable it, or restrict the allowed origins, via environment variables.

| Variable               | Description                                                                                                                                                                                    | Default |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `EXPRESS_ENABLE_CORS`  | Set to `false` (or any non-empty value other than `true`) to disable CORS. Unset or empty enables it.                                                                                          | `true`  |
| `EXPRESS_CORS_OPTIONS` | JSON string of [CORS options](https://github.com/expressjs/cors#configuration-options) passed directly to `app.enableCors()`. Must be valid JSON; invalid JSON crashes on startup (fail-fast). | `{}`    |

> **Security warning:** Enabling CORS without setting an `origin` inside `EXPRESS_CORS_OPTIONS` defaults to `Access-Control-Allow-Origin: *`.
> Always set an explicit origin allowlist in production.

Example `.env` snippet:

```dotenv
EXPRESS_ENABLE_CORS=true
EXPRESS_CORS_OPTIONS={"origin":["https://admin.example.com","https://wallet.example.com"],"credentials":true}
```

## Development tools

```bash
# Type-check all source code
yarn check-types

# Type-check only `src`
yarn check-types:src

# Type-check only `test`
yarn check-types:test

# Lint
yarn lint

# Format with Prettier
yarn format
```

## Environment Variables

This section is the canonical reference for runtime configuration. Defaults match the values committed in `src/config/`.

### Security-sensitive variables

The defaults of the following variables are development/test credentials that are publicly visible in this repository (`src/config/insecure-defaults.ts`). They are convenient for local exploration but **must be replaced in any real deployment**.

| Variable                         | Checked when                      |
| -------------------------------- | --------------------------------- |
| `MIKRO_ORM_PASSWORD`             | Always                            |
| `WALLET_POSTGRES_PASSWORD`       | Always                            |
| `AGENT_WALLET_KEY`               | Always                            |
| `INDY_ENDORSER_SEED`             | `DID_METHODS` contains `indy`     |
| `INDY_BESU_ENDORSER_PRIVATE_KEY` | `DID_METHODS` contains `indybesu` |
| `HEDERA_OPERATOR_KEY`            | `DID_METHODS` contains `hedera`   |
| `FILE_STORAGE_MINIO_SECRET_KEY`  | `FILE_STORAGE_TARGET` is `minio`  |

At startup the service checks whether any of these is unset, empty, or still equal to its default (for `AGENT_WALLET_KEY`, also `<AGENT_LABEL>-wallet-key`):

- when `NODE_ENV` is unset, empty, `development` or `test` (case-insensitive, surrounding whitespace ignored), a warning naming the affected variables is logged and the service starts (local development and tests);
- with any other `NODE_ENV` value, including `production` in any casing, typos such as `prod`, or custom names such as `staging`, the service **refuses to start** and lists the variables that must be set.

Real deployments should set `NODE_ENV=production` explicitly: an unset `NODE_ENV` is treated as local development and only produces the warning.

The same check covers the organisation named in [X.509 request-signing certificates](#x509-request-signing-and-sd-jwt-vc-issuer-certificates), whose defaults are placeholders rather than credentials: `ACCESS_CERTIFICATE_ORGANIZATION_NAME`, `ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER`, `ACCESS_CERTIFICATE_COUNTRY`, `ACCESS_CERTIFICATE_CPS_URI`, and `ACCESS_CERTIFICATE_CONTACT_URI` unless an e-mail or phone contact is set.

### HTTP server (Express)

| Variable               | Default                                                           | Description                                                                                          |
| ---------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `EXPRESS_HOST`         | `localhost`                                                       | Host in the default URLs (`APP_ENDPOINT`, `AGENT_*_ENDPOINT`); servers listen on all interfaces.     |
| `EXPRESS_PORT`         | `3000`                                                            | Port for the REST API and Swagger UI.                                                                |
| `EXPRESS_PREFIX`       | _(unset)_                                                         | Optional global URL prefix, without a leading slash (e.g. `api`).                                    |
| `APP_ENDPOINT`         | `http://${EXPRESS_HOST}:${EXPRESS_PORT}` (+ `/${EXPRESS_PREFIX}`) | Public REST API URL used in AnonCreds tails file and status list URLs. Must be reachable by wallets. |
| `EXPRESS_ENABLE_CORS`  | `true`                                                            | Enable CORS handling.                                                                                |
| `EXPRESS_CORS_OPTIONS` | `{}`                                                              | JSON-encoded options passed to the Express CORS middleware.                                          |

`APP_ENDPOINT` falls back to the default only when it is unset: an empty `APP_ENDPOINT=` is used as is and produces relative URLs, so leave the variable out instead.

Every SD-JWT VC references a token status list under `APP_ENDPOINT` (`/token-status-lists/:id`), and wallets fetch it when they receive the credential: with a `localhost` `APP_ENDPOINT`, a phone cannot accept SD-JWT VCs. See [API — SD-JWT VC status](api.md#sd-jwt-vc-status).

### Agent transports

The agent exposes three separate ports — REST/Swagger uses `EXPRESS_PORT`, DIDComm uses two ports, and OpenID4VC uses one. The `*_ENDPOINT` variables are what gets advertised in OOB invitations and OID4VCI metadata; override them when fronting the service with a reverse proxy or a tunnel (see [Local Configuration for Heka Wallet Integration](local-config-for-heka-wallet-integration.md)).

| Variable                               | Default                                       | Description                                                              |
| -------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| `AGENT_LABEL`                          | `Heka`                                        | Label advertised by the agent (also used as the wallet store ID prefix). |
| `AGENT_WALLET_KEY`                     | `<AGENT_LABEL>-wallet-key`                    | Key of the agent's wallet store (below).                                 |
| `AGENT_HTTP_PORT`                      | `3001`                                        | DIDComm HTTP transport port.                                             |
| `AGENT_WS_PORT`                        | `3002`                                        | DIDComm WebSocket transport port.                                        |
| `AGENT_OID4VC_PORT`                    | `3003`                                        | OpenID4VCI / OpenID4VP endpoint port.                                    |
| `AGENT_HTTP_ENDPOINT`                  | `http://${EXPRESS_HOST}:${AGENT_HTTP_PORT}`   | Public DIDComm HTTP URL advertised externally.                           |
| `AGENT_WS_ENDPOINT`                    | `ws://${EXPRESS_HOST}:${AGENT_WS_PORT}`       | Public DIDComm WebSocket URL advertised externally.                      |
| `AGENT_OID4VCI_ENDPOINT`               | `http://${EXPRESS_HOST}:${AGENT_OID4VC_PORT}` | Public OID4VCI base URL advertised externally.                           |
| `AGENT_AUTO_ACCEPT_MEDIATION_REQUESTS` | `true`                                        | Auto-accept incoming mediation requests.                                 |

Set `AGENT_WALLET_KEY` before the first start: the wallet store opens only with the key it was created with. A store created without it has the key `<AGENT_LABEL>-wallet-key` (`Heka-wallet-key` by default): development keeps opening it, but production refuses that key, so create a production store with `AGENT_WALLET_KEY` set.

### Persistence (PostgreSQL)

The service uses two separate Postgres instances (or two databases on the same instance) — one for application state via MikroORM, and one for agent wallets via Askar.

**Application database (MikroORM):**

| Variable                  | Default                 | Description                                              |
| ------------------------- | ----------------------- | -------------------------------------------------------- |
| `MIKRO_ORM_DATABASE_TYPE` | `postgresql`            | Database driver. PostgreSQL is the only tested option.   |
| `MIKRO_ORM_HOST`          | `localhost`             | Database host.                                           |
| `MIKRO_ORM_PORT`          | `5432`                  | Database port.                                           |
| `MIKRO_ORM_USER`          | `heka`                  | Database user.                                           |
| `MIKRO_ORM_PASSWORD`      | `heka1`                 | Database password.                                       |
| `MIKRO_ORM_DATABASE`      | `heka-identity-service` | Database name.                                           |
| `MIKRO_ORM_LOGGING`       | `all`                   | MikroORM logging level. Set to a falsy value to disable. |

**Agent wallet database (Askar):**

| Variable                   | Default     | Description               |
| -------------------------- | ----------- | ------------------------- |
| `WALLET_POSTGRES_HOST`     | `localhost` | Wallet database host.     |
| `WALLET_POSTGRES_PORT`     | `5432`      | Wallet database port.     |
| `WALLET_POSTGRES_USER`     | `heka`      | Wallet database user.     |
| `WALLET_POSTGRES_PASSWORD` | `heka1`     | Wallet database password. |

All wallets live in one Askar store, in the database `<AGENT_LABEL>-wallet-id` (`Heka-wallet-id` by default): the agent's own wallet, and one profile per tenant wallet (user, organization and role wallets). A new wallet adds a profile to that database, not a database of its own.

Privileges of `WALLET_POSTGRES_USER`:

- **First start:** Askar creates the store database itself, so the user needs `CREATEDB` (or superuser). Don't create the database beforehand: an empty database is not provisioned, and the service fails to open it.
- **Afterwards:** the user works only in that database, which it owns. `CREATEDB` is no longer needed and can be revoked.

### Authentication (OIDC)

API requests must carry a Bearer token issued by an OpenID Connect provider — Keycloak, Auth0, or any provider that publishes a discovery document and a JWKS. The service verifies the signature against the provider's JWKS, checks `iss`, `aud` and expiry, and then reads its four contract claims through configurable claim paths. Tokens signed with a shared secret (HMAC) are not accepted.

| Variable                  | Default                            | Description                                                                                                                                                                                                                                                  |
| ------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OIDC_ISSUER_URL`         | _(required)_                       | Exact `iss` value, e.g. `http://localhost:8080/realms/heka-platform` (Keycloak) or `https://<tenant>.<region>.auth0.com/` (Auth0, with the trailing slash). The discovery document is fetched from `<issuer>/.well-known/openid-configuration` on first use. |
| `OIDC_AUDIENCE`           | _(required)_                       | Accepted `aud` value. An array `aud` is accepted when it contains this value.                                                                                                                                                                                |
| `OIDC_JWKS_URI`           | _(from discovery)_                 | JWKS endpoint override; skips discovery.                                                                                                                                                                                                                     |
| `OIDC_JWKS`               | _(unset)_                          | Inline JWKS (JSON) for dev/test; bypasses discovery and `OIDC_JWKS_URI`.                                                                                                                                                                                     |
| `OIDC_ALGORITHMS`         | `RS256`                            | Comma-separated allowed signature algorithms. HMAC algorithms are refused at startup.                                                                                                                                                                        |
| `OIDC_CLOCK_TOLERANCE`    | `15`                               | Accepted clock skew in seconds.                                                                                                                                                                                                                              |
| `OIDC_CLAIM_USER_ID`      | `sub`                              | Claim path of the stable user id.                                                                                                                                                                                                                            |
| `OIDC_CLAIM_ROLES`        | `roles`                            | Claim path of the Heka role (a string or an array).                                                                                                                                                                                                          |
| `OIDC_CLAIM_NAME`         | `name,preferred_username,nickname` | Comma-separated fallback list of display-name claim paths; the user id is the last resort.                                                                                                                                                                   |
| `OIDC_CLAIM_ORG_ID`       | `org_id`                           | Comma-separated fallback list of claim paths for the organization id; the first one present wins. The Keycloak recipe uses `heka_organization,org_id`: the organization chosen at login, else the `org_id` user attribute.                                   |
| `OIDC_CLAIM_ORG_ID_FIELD` | _(unset)_                          | Field that holds the Heka organization id inside an organization object, e.g. `heka_org_id` for Keycloak Organizations (`{ "<alias>": { "heka_org_id": ["<id>"] } }`).                                                                                       |

The service refuses to start when `OIDC_ISSUER_URL` or `OIDC_AUDIENCE` is missing, and logs the effective issuer, audience, key source and claim paths at startup. A failed discovery is reported as a server error, not as `401`, so a wrong `OIDC_ISSUER_URL` is distinguishable from a bad token. A failed JWKS fetch (non-200 response, invalid JSON, timeout) is reported as `401`, like a bad token; the warning in the log carries the cause, e.g. `Expected 200 OK from the JSON Web Key Set HTTP response`. Only an unreachable JWKS host is a server error.

#### Token introspection (revocation check)

By default tokens are verified statelessly, so a token revoked at the provider (logout, ended session, admin revocation) keeps working until it expires. With token introspection enabled, the service also asks the provider about every bearer token that passed signature verification, using OAuth 2.0 Token Introspection ([RFC 7662](https://www.rfc-editor.org/rfc/rfc7662)), and rejects it unless the answer is `{"active": true}`. The check runs before the user and the wallet are looked up or provisioned, for both REST requests and WebSocket connections.

| Variable                                | Default               | Description                                                                                                                          |
| --------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `OIDC_INTROSPECTION_ENABLED`            | `false`               | `true` or `false` (any case) to turn the check on or off; any other value is refused at startup.                                     |
| `OIDC_INTROSPECTION_URL`                | _(from discovery)_    | Introspection endpoint; when unset it is taken from `introspection_endpoint` in the discovery document. Must be https in production. |
| `OIDC_INTROSPECTION_CLIENT_ID`          | _(required if on)_    | Confidential client the service authenticates with.                                                                                  |
| `OIDC_INTROSPECTION_CLIENT_SECRET`      | _(required if on)_    | Its secret. The shipped dev secret and secrets shorter than 16 characters are refused in production.                                 |
| `OIDC_INTROSPECTION_CLIENT_AUTH_METHOD` | `client_secret_basic` | `client_secret_basic` or `client_secret_post`.                                                                                       |
| `OIDC_INTROSPECTION_TIMEOUT_MS`         | `3000`                | Deadline for one introspection or discovery request.                                                                                 |

The check fails closed: for the introspection request, an inactive token, `429`, `5xx`, a redirect, a timeout, a network error or a malformed answer all result in `401`. Rejected client credentials (`400`/`401`/`403` from the provider, logged as an error) and discovery failures (HTTP error, redirect, timeout, an `issuer` that differs from `OIDC_ISSUER_URL`, no valid `introspection_endpoint`, an http endpoint in production) are server errors (`500`), like a failed JWKS discovery. In production (any `NODE_ENV` other than unset, `development` or `test`) the introspection endpoint (configured or discovered) and the issuer used for discovery must be https; a configured http endpoint or an http issuer without `OIDC_INTROSPECTION_URL` is refused at startup. The check itself logs neither the token nor the client secret.

Provider notes:

- **Keycloak** answers only for tokens whose audience contains the calling client, so authenticate as the `OIDC_AUDIENCE` client. The shipped `heka-platform` realm gives the `heka-identity-service` client a dev secret for this (`dev-only-heka-identity-service-secret-do-not-use-in-production`); it still has no login flows.
- **Auth0** has no RFC 7662 endpoint for access tokens, so leave the check disabled and rely on short access token lifetimes.

Trade-offs: every authenticated request makes one extra call to the provider, adding its latency, and the API is unavailable (`401`) whenever the provider is unreachable. On the notifications WebSocket every refusal, a server error included, closes the socket with code `3000` (`Unauthorized`), so a client cannot tell a revoked token from a misconfiguration; check the server log. A WebSocket connection is checked once, at the handshake: a token revoked later keeps an open socket until the token's `exp`, when the service closes it.

#### Claim paths

A claim path is resolved in this order: as a literal top-level key (so namespaced names such as `https://heka/roles` work as-is), as a JSON pointer when it starts with `/` (RFC 6901, e.g. `/realm_access/roles` or `/https:~1~1heka~1roles`), otherwise as a dotted path (`realm_access.roles`).

#### Required JWT claims

`TokenVerifier` (`src/common/auth/token-verifier.service.ts`) verifies the token and `mapClaims` (`src/common/auth/claims.ts`) applies the contract. The claim names below are the defaults; each one is read through its `OIDC_CLAIM_*` path.

| Claim (default path)           | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sub` (`OIDC_CLAIM_USER_ID`)   | Yes      | Stable user identifier, at most 255 characters. Used to provision and look up the user record. The Keycloak recipe keeps `sub`, the Keycloak user id; the Auth0 recipe points it at `https://heka/heka_uid`, which the Actions fill from `app_metadata.heka_uid` (falling back to `sub`). The shipped accounts (`demo`, `admin`, `heka-demo`) have the same fixed id on both providers, so they act in the same wallets.                                                                                                                                                                 |
| `roles` (`OIDC_CLAIM_ROLES`)   | Yes      | A string or an array. Values that aren't Heka roles are ignored, and exactly one Heka role must remain: `Admin`, `OrgAdmin`, `OrgManager`, `OrgMember`, `Issuer`, `Verifier` or `User`. It decides the wallet in both modes, and permissions when the [role model](#role-model) is enabled. Roles are assigned in the OIDC provider; see [Managing roles](#managing-roles).                                                                                                                                                                                                              |
| `name` (`OIDC_CLAIM_NAME`)     | No       | User-facing display name; also used as the wallet label on first sight. Falls back to the user id.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `org_id` (`OIDC_CLAIM_ORG_ID`) | Depends  | Organization identifier. Required for `OrgAdmin`, `OrgManager`, `OrgMember`, `Issuer` and `Verifier`; ignored for `Admin` and `User`, who act outside any organization (a provider includes one, for example, for a new sign-up added to an organization before they get an organization role). Accepted shapes: a string; a single-element array; or an object with exactly one key, the organization, whose `OIDC_CLAIM_ORG_ID_FIELD` is read (without a field, the key itself is the id). A claim listing two or more organizations is rejected (`401`): the login has to select one. |
| `iss` / `aud`                  | Yes      | Standard JWT claims. They must match `OIDC_ISSUER_URL` and `OIDC_AUDIENCE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The `tenantId` is **not** a JWT claim — it is derived internally from `(role, sub, org_id)` on first request and persisted with the auto-provisioned wallet. See [Concepts and Glossary — Multi-Tenancy](concepts.md#multi-tenancy).

### Wallet preparation

| Variable                      | Default | Description                                                                                                                        |
| ----------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `PREPARE_WALLET_LOCK_TIMEOUT` | `300`   | Seconds a `POST /prepare-wallet` call waits while another call prepares the same wallet, on any instance, before it returns `503`. |

`POST /prepare-wallet` calls for one wallet run one at a time, also across Identity Service instances. A PostgreSQL advisory lock on the wallet id is held on a dedicated database connection for the whole preparation. A concurrent caller (for example, a second member of a shared organization wallet) waits, then gets the fully prepared wallet. A repeated call creates whatever is still missing: a DID that failed before, OID4VC records, schema registrations on a DID created later. The `dids` list in the response reports each DID method as `created`, `existing`, `failed` (retried by the next call) or `skipped` (not allowed for the role).

### Role model

| Variable             | Default | Description                                                                                                                            |
| -------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `ROLE_MODEL_ENABLED` | `false` | Set to `true` to enforce the roles allowed on each endpoint and the DID controller. When disabled, every user can call every endpoint. |

The flag doesn't change roles or wallets, so it can be changed with a restart without affecting data. See [Concepts — Role model](concepts.md#role-model).

#### Managing roles

Roles are assigned in the OIDC provider, not in the Identity Service. The shipped recipes set safe defaults:

- every new user gets `User` (a personal `User_<id>` wallet);
- the SSO service account is `OrgAdmin` of its own organization `heka-sso`;
- the demo service account, whose token is public, is `User`;
- `Admin` is never a default. Every `Admin` acts in the one shared `Administration` wallet, the platform identity, so give it only to platform operators.

How to create the first `Admin`, keep operators, assign organization roles and recover access is described for each provider in the Keycloak README, [Managing roles](../../heka-sso-service/keycloak/README.md#managing-roles), and the Auth0 README, [Managing roles](../../heka-sso-service/auth0/README.md#managing-roles).

A role change reaches the Identity Service with the user's next access token. It also moves the user to another wallet; the previous wallet keeps its data.

#### Upgrading an existing deployment

A fresh deployment needs no action. A deployment that still runs heka-auth-service changes two things at once: the role model of #215 (shared `Administration` wallet, wallet-owned schemas, the `ROLE_MODEL_ENABLED` flag), and the switch to an OIDC provider. Plan the switch as one maintenance window. The points below describe what changes.

1. **`Admin` tokens use a shared wallet.** Every `Admin` now acts in the shared `Administration` wallet instead of a personal `Administration_<sub>` wallet. DIDs, connections, credentials and OID4VC records in the previous wallets aren't deleted, but they can't be reached through the API anymore. All other wallets are unchanged.
2. **Schemas move to wallets.** Migration `Migration20260924120000` makes each schema belong to a wallet of the user who created it. That is the wallet whose primary DID registered it; otherwise it is the creator's wallet whose ID sorts first alphabetically. Wallets have no creation date, so this isn't necessarily the oldest one. No data is deleted, and the creator stays the schema's issuer. For accounts that were `Admin` before this release, that wallet is their previous `Administration_<sub>` wallet, so their schemas aren't visible from the shared `Administration` wallet, or from the `User_<sub>` wallet of a reassigned account. Templates and credential status lists still belong to their users.
3. **Role restrictions are off by default.** Before #215, the Identity Service always enforced the per-endpoint role lists. For example, only `Admin`, `OrgAdmin` and `Issuer` could call `POST /dids`, and invitations, offers, proofs, OID4VC sessions, status lists and credential definitions were limited to specific roles. With the default `ROLE_MODEL_ENABLED=false`, no role is checked: every token can do everything in the wallet it acts in. If you rely on these role lists, set `ROLE_MODEL_ENABLED=true`; the enabled mode enforces the same lists as before.
4. **Only real operators stay `Admin`.** Before #215, sign-up let the client choose its role, and the Web UI and `prepare-demo-user.ts` registered every account as `Admin`. Moved to the OIDC provider unchanged, all these accounts would act in the shared `Administration` wallet and see each other's resources. Keep `Admin` for real operators only, and give every other account `User`.
5. **Accounts keep their wallets only with the same id.** An account lands in its previous wallet when its token carries its heka-auth-service id as `heka_uid`, the same role, and, for organization roles, `org_id` = the deployment's `ORG_ID`.
6. **Switch the services.** Configure the Identity Service with `OIDC_*` (see [Authentication (OIDC)](#authentication-oidc)), then switch the SSO service and the Web UI. Tokens issued by heka-auth-service stop working at once, so users sign in again. From then on, role changes are made in the provider and apply with the next access token (see [Managing roles](#managing-roles)).
7. **Re-create the service accounts' wallets.** The SSO service now authenticates as its own service account (`OrgAdmin` of `heka-sso` in both recipes), and the demo pages as `heka-demo` (`User`). Both get new wallets.
   - With the SSO account's token, call `POST /prepare-wallet`. Set `IDENTITY_SERVICE_PUBLIC_VERIFIER_ID` and `IDENTITY_SERVICE_REQUEST_SIGNER_DID` to the DID it returns, and restart the SSO service.
   - Run `yarn prepare-demo-user` in the Web UI and rebuild it.
8. **Tell former `Admin`s who are now `User`s** that they start in an empty `User_<id>` wallet. Their earlier data stays in the old wallet.
9. **Retire heka-auth-service** once users can sign in through the OIDC provider. Keep its database dump until then.
10. **The organization administration API is removed** (also for deployments already on an OIDC provider). The `OrgAdmin` role stays.
    - `GET /organization/members`, `PUT /organization/members/{memberId}/role` and the `ORG_ADMIN_*` settings are gone. Organization roles, `OrgAdmin` included, are assigned in the provider only (see [Managing roles](#managing-roles)).
    - Remove `ORG_ADMIN_*` from the environment; the service ignores them. Delete the `heka-identity-admin` client (Keycloak) or the `heka-identity-admin` application with its Management API grant (Auth0).

#### Provider recipes

**Keycloak** — the `heka-platform` realm shipped in [`heka-sso-service/keycloak/realm-heka-platform.json`](../../heka-sso-service/keycloak/README.md) already contains the recipe: a client `heka-identity-service` (no login flows; its secret is used only for [token introspection](#token-introspection-revocation-check)) owning the client roles `Admin`, `OrgAdmin`, `OrgManager`, `OrgMember`, `Issuer`, `Verifier`, `User`, and on each client that requests tokens the protocol mappers User Client Role → claim `roles` (multivalued, in the access token), User Attribute `org_id` → `org_id`, User Property `id` → `heka_uid`, and Audience `heka-identity-service`. The display name comes from the built-in `profile` scope (`name` / `preferred_username`), which the default `OIDC_CLAIM_NAME` fallback list already reads. Roles: the default group `heka-users` grants `User` to every new user, and the group `heka-admins` grants `Admin` to operators. Organizations: the realm has Keycloak Organizations enabled; the Web UI requests the `organization` scope, so a member of several organizations picks one at login, and the client mapper `heka organization` emits it as `heka_organization` with the organization attribute `heka_org_id`. Then set `OIDC_ISSUER_URL=http://<keycloak>/realms/heka-platform`, `OIDC_AUDIENCE=heka-identity-service`, `OIDC_CLAIM_ORG_ID=heka_organization,org_id` and `OIDC_CLAIM_ORG_ID_FIELD=heka_org_id`; the other claim paths keep their defaults. For another realm, recreate the same client (with a client secret when token introspection is enabled), roles and mappers.

**Auth0** — the recipe lives in [`heka-sso-service/auth0`](../../heka-sso-service/auth0/README.md): `setup-tenant.sh` creates the API `https://heka-identity` (RS256), the SPA and machine-to-machine applications, the Heka roles, and deploys two Actions (`post-login`, `credentials-exchange`) that set the namespaced custom claims `https://heka/roles` (array with one role), `https://heka/name`, `https://heka/org_id` and `https://heka/heka_uid` on access tokens requested with that audience — namespaced names are mandatory in Auth0 access tokens with an API audience. Then set `OIDC_ISSUER_URL=https://<tenant>.<region>.auth0.com/` (trailing slash), `OIDC_AUDIENCE=https://heka-identity`, `OIDC_CLAIM_ROLES=https://heka/roles`, `OIDC_CLAIM_NAME=https://heka/name,name,nickname`, `OIDC_CLAIM_ORG_ID=https://heka/org_id` and `OIDC_CLAIM_USER_ID=https://heka/heka_uid`. Clients must request the API `audience`, otherwise Auth0 issues opaque access tokens. A login through an Auth0 Organization (the Web UI sends `organization` when `REACT_APP_OIDC_ORGANIZATION` is set) carries that organization's `metadata.heka_org_id` as `https://heka/org_id` and the role of the membership.

### Demo token broker

The web UI's public demo pages (Demo, Age verification) run without a signed-in user. Instead of a long-lived token baked into the web bundle, they call `GET /demo/token` on this service, which returns a short-lived access token of a dedicated **demo service account** obtained with an OAuth 2.0 Client Credentials grant from the OIDC provider above (`{ "access_token", "token_type": "Bearer", "expires_in" }`). The token is cached and re-acquired a minute before it expires, so the provider sees one grant per token lifetime however many browsers open the demo. The endpoint is optional: it answers `404` until all three required settings are present, and `502` when the provider does not issue a token.

| Variable                  | Default              | Description                                                                                                                                                                    |
| ------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DEMO_TOKEN_URL`          | _(unset: disabled)_  | Provider token endpoint, e.g. `http://localhost:8080/realms/heka-platform/protocol/openid-connect/token` or `https://<tenant>.<region>.auth0.com/oauth/token`.                 |
| `DEMO_CLIENT_ID`          | _(unset: disabled)_  | Confidential client with a service account that carries the demo tenant's claims: `heka-demo` in the shipped Keycloak realm, the `heka-demo` application's client id in Auth0. |
| `DEMO_CLIENT_SECRET`      | _(unset: disabled)_  | Its secret. Production refuses the dev secret of the shipped realm and secrets shorter than 16 characters.                                                                     |
| `DEMO_CLIENT_AUTH_METHOD` | `client_secret_post` | `client_secret_post` or `client_secret_basic`.                                                                                                                                 |
| `DEMO_TOKEN_PARAMS`       | _(none)_             | Extra form fields for the token request as a JSON object, e.g. `{"audience":"https://heka-identity"}` for Auth0.                                                               |
| `DEMO_TOKEN_RATE_LIMIT`   | `30`                 | Requests per minute per client IP accepted by `GET /demo/token` (`429` above it). Only this endpoint is rate-limited.                                                          |

Anyone can call the endpoint, as anyone could read the bundled token before, so keep the demo account on the minimum role it needs (`User` in both recipes; never `Admin`, which would hand every visitor the shared `Administration` wallet) and keep the provider's access-token lifetime for that client short (minutes). The three settings must be set together; a partial set is a startup error. The rate limit keys on the connecting address, and Express `trust proxy` is not configurable yet: behind a reverse proxy every visitor shares the proxy's address, so `DEMO_TOKEN_RATE_LIMIT` applies to all visitors together.

**What a visitor can do with the demo token.** With `ROLE_MODEL_ENABLED=false` (the default), `User` may call every endpoint, so any visitor can act as the shared demo tenant:

- create DIDs, and change and deactivate the demo tenant's DIDs (`PATCH /dids/:did`, `POST /dids/:did/deactivate`): on did:hedera each change is an HCS message paid by the operator account, and deactivation is final; on did:indy the writes go to the shared ledger;
- revoke the demo tenant's issued credentials (`POST /credentials/:id/revoke`, `POST /openid4vc/issuance-session/:id/revoke`), and revoke or reinstate entries of the demo account's Bitstring Status Lists (`PUT /status-lists/:id`);
- register AnonCreds schemas, credential definitions and revocation registries with the demo tenant's DIDs (`POST /schemas`, `POST /credential-definitions`, `POST /v2/schemas/:id/registration`, `POST /revocation-registries`): each is a ledger write, on did:indy to the shared ledger, on did:hedera paid by the operator account;
- change the demo tenant's profile and webhook (`PATCH /user`, which every role may call, also with the role model on).

That is acceptable for local development. For anything reachable by others, enable the role model (`User` then can do none of this except change the profile and webhook) or leave the broker unset.

The demo account is created by the provider recipe: the Keycloak realm ships the `heka-demo` client with a service-account user of fixed id `e5f6a7b8-c9d0-4e1f-a2b3-c4d5e6f7a8b9`, and `setup-tenant.sh` creates an Auth0 machine-to-machine application `heka-demo` whose metadata carries the same `heka_uid`, so the demo tenant and its DID are the same on both providers. The web UI's `yarn prepare-demo-user` then obtains a token from the broker, prepares that tenant's wallet through `/prepare-wallet` and records the DID for the build (see the [web UI README](../../heka-identity-service-web-ui/README.md#creation-of-pre-defined-demo-user)).

### Contributor verification (optional)

Off by default. When enabled, a signed-in Heka user links a GitHub account, proves ownership of a GPG key published on that account, and receives a GitHub contributor credential (SD-JWT VC over OpenID4VCI). The flow, the credential's claims and the known limitations are in [Contributor onboarding](contributor-onboarding.md). When disabled, the routes under `/v2/contributor-onboarding`, `/v2/gpg-challenge` and `/v2/contributor-credential` are not registered (`404`), and the GitHub and issuer settings are loaded with the rest of the configuration but neither required nor validated; the feature's five tables (`contributor_binding`, `contributor_audit_event`, `oauth_link_attempt`, `gpg_challenge`, `contributor_credential_issuance`) are created by the migrations either way. The committed `docs/swagger-spec.yaml` is generated with `CONTRIBUTOR_VERIFICATION_ENABLED=true`: regenerate it with the flag on, or its contributor paths drop out.

| Variable                           | Default                                       | Description                                                                                                                                          |
| ---------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONTRIBUTOR_VERIFICATION_ENABLED` | `false`                                       | `true` or `false` (empty = `false`); any other value is a startup error.                                                                             |
| `GITHUB_CLIENT_ID`                 | _(unset)_                                     | GitHub OAuth app client id. Required when enabled.                                                                                                   |
| `GITHUB_CLIENT_SECRET`             | _(unset)_                                     | Its secret. Required when enabled; also used to revoke each GitHub token right after the account is read.                                            |
| `GITHUB_CALLBACK_URL`              | _(unset)_                                     | The callback registered with the OAuth app: the web UI page `/github/callback`, e.g. `http://localhost:8000/github/callback`. Required when enabled. |
| `GITHUB_OAUTH_AUTHORIZE_URL`       | `https://github.com/login/oauth/authorize`    | Override for tests or GitHub Enterprise.                                                                                                             |
| `GITHUB_OAUTH_TOKEN_URL`           | `https://github.com/login/oauth/access_token` | Override for tests or GitHub Enterprise.                                                                                                             |
| `GITHUB_USER_API_URL`              | `https://api.github.com/user`                 | Authenticated user endpoint. The REST API root used for `/users/<login>` and token revocation is derived from it.                                    |
| `GITHUB_GPG_KEY_BASE_URL`          | `https://github.com`                          | Host of the public key files, `<base>/<login>.gpg`.                                                                                                  |
| `GITHUB_REQUEST_TIMEOUT_MS`        | `8000`                                        | Deadline for each GitHub request; a positive integer.                                                                                                |
| `CONTRIBUTOR_ISSUER_ORG_ID`        | _(unset)_                                     | The issuer organization: its wallet (`Organization_<id>`) issues the credential. Required when enabled; no whitespace.                               |
| `CONTRIBUTOR_ISSUER_DID`           | _(unset)_                                     | The DID of that wallet that signs the credential, `did:<method>:<id>`. Required when enabled.                                                        |

When enabled, every problem is reported at startup in one error: the three OAuth app settings or the two issuer settings missing, a URL that is not http(s) (or not `https` in production), a timeout that is not a positive integer, an organization id with whitespace, or an issuer DID that is not `did:<method>:<id>`.

**GitHub OAuth app.** Create an OAuth app (not a GitHub App) with the callback URL above. The service requests no scopes: the account id and login come from the token's own user, and the key from the public `.gpg` file. It uses PKCE, binds the single-use state to the user who started the link, and revokes the token once the account is read.

**Issuer.** The credential is issued by the wallet of the organization `CONTRIBUTOR_ISSUER_ORG_ID`, signing with `CONTRIBUTOR_ISSUER_DID`, through the organization's own OpenID4VC offer: it gets a token status list entry, and operators revoke it from the organization's issued credentials. An OrgAdmin of the organization sets it up through the web UI (wallet, DID, the `GitHub Contributor` schema and its `vc+sd-jwt` registration on the DID). The service writes nothing into the organization: it checks the setup at startup (a warning names what is missing) and on every offer, which answers `503` until the setup is complete. Members of the organization who may offer credentials there can also issue one with these claims through the generic routes (see [the issuer](contributor-onboarding.md#the-issuer)).

**Rate limits.** Each contributor route accepts 10 requests per minute per user, the offer state (which the web UI polls) 60 (`429` above it). The counters live in the process, so several instances each count separately, as for the demo token broker. GitHub's own limit applies too: the verification step reads `api.github.com/users/<login>` and `<login>.gpg` without credentials, and GitHub allows 60 such requests per hour per IP address, shared by every user of the instance (see [limitations](contributor-onboarding.md#limitations)).

### Ledger / DID methods

| Variable      | Default               | Description                                                                                                |
| ------------- | --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `DID_METHODS` | `indy,key,jwk,hedera` | Comma-separated list of enabled DID methods. Supported values: `key`, `jwk`, `indy`, `hedera`, `indybesu`. |

**Hyperledger Indy** — when `indy` is enabled:

| Variable                   | Default                                        | Description                                                                                                                                                                                                                                    |
| -------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INDY_ENDORSER_SEED`       | _(dev seed)_                                   | Endorser seed for writing to the Indy network.                                                                                                                                                                                                 |
| `INDY_ENDORSER_DID`        | `did:indy:bcovrin:test:4bbYgjU6JbV4DShPbGoQcA` | Endorser DID.                                                                                                                                                                                                                                  |
| `INDY_ENDORSE_DID_CHANGES` | `false`                                        | `true`: the endorser also signs DID updates and deactivations. Needed on ledgers whose auth rules require an endorser for DIDs without a role (the did:indy spec leaves it to the ledger); BCovrin test accepts the DID's own signature alone. |

Credo signs endorsements with the wallet of the tenant whose DID, schema, credential definition or revocation registry is written, so the endorser DID and its key (from `INDY_ENDORSER_SEED`) are imported into each such wallet on its first Indy write. The endorser also creates every did:indy DID, which makes it that DID's guardian on Indy Node: whoever holds `INDY_ENDORSER_SEED` can assign a verkey to a deactivated did:indy DID, reactivating or taking it over (see [DID update and deactivation](api.md#did-update-and-deactivation)). Keep the seed as protected as the DIDs it created.

**Indy Besu** — when `indybesu` is enabled:

| Variable                         | Default                 | Description                                                                                                                                                                                   |
| -------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INDY_BESU_CHAIN_ID`             | `1337`                  | EVM chain ID.                                                                                                                                                                                 |
| `INDY_BESU_NODE_ADDRESS`         | `http://localhost:8545` | RPC endpoint.                                                                                                                                                                                 |
| `INDY_BESU_NETWORK`              | `testnet`               | Indy Besu network identifier.                                                                                                                                                                 |
| `INDY_BESU_ENDORSER_PRIVATE_KEY` | _(dev key)_             | Private key (32-byte hex) of the platform account that submits the endorsed DID, schema and credential definition transactions; it needs the Trustee, Endorser or Steward role on the ledger. |
| `INDY_BESU_ENDORSE_DID_CHANGES`  | `false`                 | `true`: DID updates and deactivations are signed by the DID's account and submitted by the endorser, for networks where DID accounts may not send transactions.                               |

The dev endorser key is **public** (it is in this repository) and a Trustee only on a local network ([Local Indy-Besu network](#local-indy-besu-network)). Production must set its own key. Updates and deactivations of DIDs use it only with `INDY_BESU_ENDORSE_DID_CHANGES=true`; otherwise each DID's own account sends them. The endorser key stays in the service configuration; it is never imported into tenant wallets.

The DID key is a secp256k1 key in the tenant wallet; the DID's own key signs the endorsing data and the endorser account submits the transaction.

**Hedera** — see [Hedera Integration](hedera.md) for the full guide. Variables:

| Variable              | Default         | Description                                                                 |
| --------------------- | --------------- | --------------------------------------------------------------------------- |
| `HEDERA_NETWORK`      | `testnet`       | One of `testnet`, `mainnet`, `previewnet`.                                  |
| `HEDERA_OPERATOR_ID`  | _(dev account)_ | Operator account ID (`0.0.<account-num>`). **Replace for non-trivial use.** |
| `HEDERA_OPERATOR_KEY` | _(dev key)_     | DER-encoded Ed25519 private key. **Replace for non-trivial use.**           |

### mDoc issuance

Each tenant provisions its own mdoc issuer PKI through `POST /mdoc-issuers`: a self-signed IACA (published on the scheme trust list) that signs short-lived Document Signer Certificates. The service-wide variables below are the defaults a tenant may override per request (`profile`, `organizationIdentifier`, `certificatePolicyOid`, `country`, `authorityName`, `docType`, `validityDays`). These values apply when the issuer is first provisioned, and `POST /prepare-wallet` provisions it with the service defaults. An issuer can't be replaced: once a tenant has one, a request that names another value is refused with 409.

An mdoc is valid for a year, never beyond the `notAfter` of the DSC that signs it. A DSC signs mdocs while it has at least a year left and is then replaced; it never outlives its IACA, and an IACA lives at least one DSC lifetime (457 days).

| Variable                              | Default                 | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MDOC_ISSUER_COUNTRY`                 | `US`                    | ISO 3166-1 alpha-2 country of the IACA subject and of the trust-list entry.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `MDOC_ISSUER_AUTHORITY`               | `Heka`                  | Issuing authority name (IACA subject `O`; also the default scheme-operator name of the trust lists).                                                                                                                                                                                                                                                                                                                                                                        |
| `MDOC_DEFAULT_DOCTYPE`                | `org.iso.18013.5.1.mDL` | Default mdoc `docType` a tenant IACA is authoritative for.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `MDOC_ISSUER_PROFILE`                 | `mdl`                   | IACA / DSC certificate profile: `mdl` (ISO 18013-5 / AAMVA, US), `mdl-eu` (mDL under the EU profile), `eudi-pid` (ETSI TS 119 412-6 PID Provider sign/seal certificate) or `eudi-eaa` (non-qualified EAA Provider certificate). EU profiles emit the EN 319 412-3 legal-person DN, `certificatePolicies`, an AIA `caIssuers` pointer to `GET /mdoc-issuers/certificates/{fingerprint}` and, for `eudi-pid`, the `id-etsi-qct-pid` QcType. An unknown name refuses to start. |
| `MDOC_ISSUER_ORGANIZATION_IDENTIFIER` | _(unset)_               | EN 319 412-1 `organizationIdentifier` of the issuing legal person (e.g. `VATDE-0123456789`, `NTRDE-…`, `LEIXG-…`). **Required for EU profiles**; provisioning fails without it. In a multi-tenant deployment every tenant should pass its own value in the provisioning request.                                                                                                                                                                                            |
| `MDOC_ISSUER_CERTIFICATE_POLICY_OID`  | _(unset)_               | The operator's certificate-policy OID carried in `certificatePolicies` of every EU DSC (EN 319 412-2 §4.3.3). **Required for EU profiles**; provisioning fails without it.                                                                                                                                                                                                                                                                                                  |

The mdoc issuer certificates cannot be revoked, and neither can the mdocs they sign: see [Limits of X.509 signing and trust](#limits-of-x509-signing-and-trust).

### X.509 request signing and SD-JWT VC issuer certificates

Tenants provision X.509 request-signing identities through `POST /x509/signers` (OpenID4VP `x509_hash` / `x509_san_dns` client id schemes). Every signer certificate is issued by the service-wide root CA as an ETSI TS 119 411-8 access certificate (policy `NCP-l-eudiwrp`) that names the operator's organisation, configured below; for `x509_san_dns` it also carries the host of `AGENT_OID4VCI_ENDPOINT` as SAN dNSName, so after that host changes (a new tunnel, for example) the signer has to be rotated (`POST /x509/signers/:id/rotate`) before it can sign a request again. A wallet pins the signer's certificate or trusts the root CA (`GET /x509/signers/root-certificate`). Certificate validity requested through the API is bounded (1 day up to 10 years, and never beyond the root CA's own lifetime).

For HAIP-style SD-JWT VC issuance (`issuerMode: "x5c"`) every OpenID4VCI issuer receives an issuer certificate under the same root CA, with its credential issuer identifier as SAN URI. This needs no configuration. A credential issuer identifier has one holder: when an issuer of another wallet already has a certificate for it, an `x5c` offer is refused with 409.

The service creates its root CA with the first certificate it issues, which can be the trust list signer that the first request for a trust list creates. A lock keeps a second root from being created, but it covers one process only: with several instances of the service, let one instance create the root before starting the others, for example with one `GET /trust-list/wrpac-providers`.

| Variable                                     | Default                                                     | Description                                                                                                                                                                     |
| -------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCESS_CERTIFICATE_ORGANIZATION_NAME`       | `Example Organization (placeholder)`                        | Legal name of the operator (`O`).                                                                                                                                               |
| `ACCESS_CERTIFICATE_ORGANIZATION_IDENTIFIER` | `NTRXX-PLACEHOLDER`                                         | The operator's `organizationIdentifier`: a semantic identifier per ETSI EN 319 412-1 clause 5.1.4, such as `VATDE-123456789`, `NTRDE-HRB12345` or `LEIXG-529900T8BM49AURSDO55`. |
| `ACCESS_CERTIFICATE_COUNTRY`                 | `XX`                                                        | ISO 3166-1 alpha-2 country code of the operator (`C`), in upper case.                                                                                                           |
| `ACCESS_CERTIFICATE_COMMON_NAME`             | the organisation name                                       | Trade or service name that users recognise (`CN`).                                                                                                                              |
| `ACCESS_CERTIFICATE_CPS_URI`                 | `https://placeholder.invalid/cps`                           | URL of the certification practice statement the certificates refer to.                                                                                                          |
| `ACCESS_CERTIFICATE_CONTACT_URI`             | `https://placeholder.invalid/support`, if no contact is set | Support website of the operator. One contact of the three is enough.                                                                                                            |
| `ACCESS_CERTIFICATE_CONTACT_EMAIL`           | _(unset)_                                                   | Support e-mail address of the operator.                                                                                                                                         |
| `ACCESS_CERTIFICATE_CONTACT_PHONE`           | _(unset)_                                                   | Support phone number in international form, digits only, such as `+4930000000`.                                                                                                 |

The placeholders are for local development: the [startup check](#security-sensitive-variables) refuses them in production. A value of the wrong form stops the service at startup. For what these certificates cannot do, see [Limits of X.509 signing and trust](#limits-of-x509-signing-and-trust).

### Trust lists and verifier trust anchors

The service publishes **Heka scheme trust lists**, ETSI TS 119 602 lists of trusted entities (LoTEs), each a compact JAdES signature served as `application/jose` and signed (ES256, `x5c`) by a list signer certificate under the service root CA. The list signer certificate carries the trusted list signing extended key usage of ETSI TS 119 612 (`id-tsl-kp-tslSigning`, `0.4.0.2231.3.0`), which no other certificate of the service carries, and wallets that trust the root accept a list only from a signer with that key usage. `GET /trust-list/eaa-providers` carries every tenant's issuer certificates (mdoc IACAs and SD-JWT VC issuer certificates) and the certificates of `TRUST_LIST_PARTNER_CERTIFICATES`; `GET /trust-list/wrpac-providers` carries the service root CA, which issues the request-signing access certificates; `GET /trust-list` is their index, with the pointers of `TRUST_LIST_POINTERS`. These routes need no token. A list's `NextUpdate` is seven days after its issue; the service signs a new list when the content changes, and otherwise a day after the last one, so a list it serves has six days or more left. Nothing learned from an upstream (EU) list is ever republished.

In its own relying-party role, the service verifies a credential that is signed under an X.509 certificate chain (an mdoc, an SD-JWT VC with `x5c`) against the issuers of the sources named in `VERIFIER_TRUST_SOURCES`, and against nothing else. A credential whose issuer chain leads to none of them is rejected. Credentials signed with a DID are not affected.

| Source     | Trusted issuers                                                                                                                                                 | Trusted for                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `registry` | The tenants' own issuers: for an mdoc the IACA of each tenant, for every other credential the service root CA, which the tenants' issuer certificates chain to. | Every credential type.                                               |
| `config`   | The certificates of `TRUST_LIST_PARTNER_CERTIFICATES`.                                                                                                          | Every credential type.                                               |
| `lotl`     | The providers of qualified attestations on the national XML lists (ETSI TS 119 612) that the EU List of Trusted Lists points to.                                | Every credential type that is not a PID type.                        |
| `lote`     | The PID providers and the public sector attestation (Pub-EAA) providers on the lists of `EU_LOTE_SOURCES` (ETSI TS 119 602).                                    | A PID provider: the PID types only. Any other provider: other types. |

The credential type is an mdoc's doctype or an SD-JWT VC's `vct`. The types named in `EU_PID_CREDENTIAL_TYPES` are person identification data: for them, of all issuers on EU lists, only the PID providers count, and a PID provider is trusted for no other type.

Which services of an EU list become issuers is fixed and cannot be configured:

| List                           | Service type                                          | Used as                                             |
| ------------------------------ | ----------------------------------------------------- | --------------------------------------------------- |
| TS 119 602 list                | `http://uri.etsi.org/19602/SvcType/PID/Issuance`      | PID provider: issuer certificates                   |
| TS 119 602 list                | `http://uri.etsi.org/19602/SvcType/PID/Revocation`    | PID provider: status list signer certificates       |
| TS 119 602 list                | `http://uri.etsi.org/19602/SvcType/PubEAA/Issuance`   | Pub-EAA provider: issuer certificates               |
| TS 119 602 list                | `http://uri.etsi.org/19602/SvcType/PubEAA/Revocation` | Pub-EAA provider: status list signer certificates   |
| TS 119 602 list, `schema` only | `http://uri.etsi.org/TrstSvc/Svctype/EAA`             | Attestation provider: issuer certificates           |
| TS 119 612 national list       | `http://uri.etsi.org/TrstSvc/Svctype/EAA/Q`           | Qualified attestation provider: issuer certificates |

No other service becomes an issuer: not a qualified certificate authority (`CA/QC`), a time stamping service, a wallet provider, or a provider of access or registration certificates. A service counts only while it is active: in a TS 119 602 list it has no status, or `notified` or `granted`; in a national list its status is `granted`. The national lists name a qualified attestation provider only once a Member State has listed one; until then `lotl` contributes no issuer. When a list names revocation services for a provider, the status lists of that provider's credentials have to be signed under those certificates; otherwise under the issuer chain of the credential itself.

The EU lists are loaded at startup and then every `VERIFIER_TRUST_REFRESH_SECONDS`, never inside a verification; only a verification that arrives before the first load has finished waits for it. When a source could load no list at all, for example because the network was not up yet, it is tried again after 15 minutes. Each list is fetched with a 15 s timeout and a size cap (20 MB per XML list, 5 MB per TS 119 602 list). National XML lists are read one at a time, as reading one takes 250 to 390 MB of memory for about a second. A list is accepted only if:

- its signature verifies with the key of a pinned signer certificate. For the EU List of Trusted Lists these are `EU_LOTL_SIGNER_CERTIFICATES`, for a national list the signers that the List of Trusted Lists publishes for it, for a TS 119 602 list the `signerCertificates` of its own source;
- that signer certificate is within its validity period;
- the list is not past its `NextUpdate` (with 5 minutes of grace);
- its sequence number is not below the one of the copy accepted before.

A list that is not accepted keeps its last accepted copy, and the log names the list and the reason. No copy is used past its own `NextUpdate`: from then on the list contributes nothing until it loads again. When the List of Trusted Lists itself is not accepted, or the document at `EU_LOTL_URL` is another list, no national list is read in that run. A certificate in a list that cannot be parsed is left out and logged, and the rest of the list is used.

What verifier trust cannot do is listed under [Limits of X.509 signing and trust](#limits-of-x509-signing-and-trust).

| Variable                          | Default                                       | Description                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRUST_LIST_SCHEME_OPERATOR`      | _(`MDOC_ISSUER_AUTHORITY`)_                   | Scheme-operator name stated in the published lists.                                                                                                                                                                                                                                                                                                                                             |
| `TRUST_LIST_PARTNER_CERTIFICATES` | _(unset)_                                     | Operator-curated partner issuer anchors (PEM blocks, or comma/whitespace-separated base64 DER). Listed in `eaa-providers` and used by the `config` verifier source. A value that is not a certificate refuses to start, whichever sources are on.                                                                                                                                               |
| `TRUST_LIST_POINTERS`             | _(unset)_                                     | JSON array `[{ "location", "signerCertificates": ["<base64 DER>"], "loteType"?, "schemeOperatorName"? }]` of external lists advertised in the `GET /trust-list` index (for example the Commission LoTEs with their OJEU-published signers). An invalid entry refuses to start.                                                                                                                  |
| `VERIFIER_TRUST_SOURCES`          | `registry,config`                             | Comma-separated sources of the issuers the service trusts when **it** verifies credentials: `registry`, `config`, `lotl`, `lote` (see the table above). `lote` requires `EU_LOTE_SOURCES`; an unknown source refuses to start.                                                                                                                                                                  |
| `VERIFIER_TRUST_REFRESH_SECONDS`  | `86400`                                       | Refresh interval of the `lotl` and `lote` sources, in seconds, at most `2147483` (about 24 days, the longest delay of a Node.js timer). A larger value refuses to start.                                                                                                                                                                                                                        |
| `EU_LOTL_URL`                     | `https://ec.europa.eu/tools/lotl/eu-lotl.xml` | URL of the EU List of Trusted Lists (ETSI TS 119 612 XML).                                                                                                                                                                                                                                                                                                                                      |
| `EU_LOTL_SIGNER_CERTIFICATES`     | _(unset — the set shipped in `@owf/eudi-tl`)_ | The signer certificates of the EU List of Trusted Lists (PEM blocks, or comma/whitespace-separated base64 DER). Unset, the certificates of the European Commission that the `@owf/eudi-tl` package ships are used; a value replaces that set. A value that is not a certificate refuses to start.                                                                                               |
| `EU_LOTL_SCHEME_TERRITORIES`      | _(unset — all)_                               | Comma-separated Member-State codes whose national lists are read, e.g. `DE,FR`.                                                                                                                                                                                                                                                                                                                 |
| `EU_LOTE_SOURCES`                 | _(unset)_                                     | JSON array of the TS 119 602 lists to read, required with `lote`. Each entry has `url`; `signerCertificates`, at least one certificate (PEM or base64 DER) that may sign this list and no other; optionally `validation`, `"profile"` (the default) or `"schema"`; and optionally `territories` (see below). An invalid entry, also an unknown property or a URL named twice, refuses to start. |
| `EU_PID_CREDENTIAL_TYPES`         | `eu.europa.ec.eudi.pid.1,urn:eudi:pid:1`      | Comma-separated credential types (mdoc doctype or SD-JWT VC `vct`, matched exactly) that count as person identification data.                                                                                                                                                                                                                                                                   |

An empty value counts as unset for these variables, and for those of [mDoc issuance](#mdoc-issuance) and [X.509 request signing](#x509-request-signing-and-sd-jwt-vc-issuer-certificates): a Compose file that passes a variable through empty leaves the default in place.

A list of `EU_LOTE_SOURCES` is a compact JAdES signature signed with ES256, ES384, ES512, RS256, RS384, RS512, PS256, PS384 or PS512. Its header names the signer certificate by `x5c`, or by `x5t#S256` or `x5t#o` when it has no `x5c`; the key always comes from the pinned copy of that certificate. The `validation` level says what the list has to be:

- `profile`: an EU PID Providers List or an EU Pub-EAA Providers List as ETSI TS 119 602 profiles them, with the deviations of the lists in use that do not change who is trusted. `territories` names the `SchemeTerritory` values such a list may declare, for example `["DE"]` for a national list; without it the list has to declare `EU`.
- `schema`: any well-formed TS 119 602 list. Use it for a list that claims no EU profile, such as the scheme list of another Heka deployment, or that does not meet its profile. Only the service types of the table above count, whatever else the list carries.

```bash
EU_LOTE_SOURCES='[{"url":"https://lists.example.eu/pid-providers.json","signerCertificates":["MIIB..."]},{"url":"https://lists.example.de/pid-provider.jwt","signerCertificates":["MIIC..."],"validation":"schema"}]'
```

#### Limits of X.509 signing and trust

These limits apply to the request signers, the mdoc and SD-JWT VC issuer certificates, Heka's trust lists and verifier trust:

- **Trust is deployment-wide.** An issuer that a source trusts is trusted in the verifications of every tenant. There is no admission of issuers per tenant or per scheme.
- **Issuer chains signed with RSA keys cannot be verified.** The key management of the agents (Askar) verifies no RSA signature, so a credential whose issuer certificate chain has an RSA-signed certificate is rejected, also when its issuer is on a list. The lists themselves may be signed with RSA keys.
- **Certificates the service issued cannot be revoked.** There is no CRL or OCSP, so a request signer or issuer certificate ends when it expires, is replaced by rotation, or leaves the trust lists.
- **mdocs cannot be revoked.** An mdoc has no status entry: it stays valid until it expires.
- **Access certificates name the operator, not the tenant.** Every request-signing certificate names the organisation of the deployment (`ACCESS_CERTIFICATE_*`), whichever tenant uses it. There are no registration certificates.
- **EU formats, not EU recognition.** The certificates and lists follow the EU formats, but a deployment is not a notified or registered party of the EU scheme, so EU wallets and verifiers do not trust it on that ground.

### Logging

| Variable                | Default            | Description                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PINO_LEVEL`            | `info`             | Logger level. One of `trace`, `debug`, `info`, `warn`, `error`, `fatal`.                                                                                                                                                                                                                                                                |
| `PINO_FILE_DESTINATION` | _(unset — stdout)_ | Path to write logs to instead of stdout.                                                                                                                                                                                                                                                                                                |
| `NODE_ENV`              | _(unset)_          | When set to exactly `production`, switches the logger to non-pretty JSON output. Unless `NODE_ENV` is unset, empty, `development` or `test` (case-insensitive, surrounding whitespace ignored), the service refuses to start with [insecure default credentials](#security-sensitive-variables); in those cases it only logs a warning. |

The `Authorization`, `Proxy-Authorization`, `Cookie` and `Sec-WebSocket-Protocol` request headers, the `Set-Cookie` response header, the OID4VCI `preAuthorizedCode`, `credentialOfferUri` and `cNonce` query parameters and the OID4VP `nonce`, `authorizationRequestUri` and `payloadState` query parameters are logged as `******` at every level. Other request data is not masked: the rest of the URL and query string is logged as is. At `debug` and `trace` the service also logs objects such as token claims, some request bodies and Credo agent data. Inside an HTTP request, values logged under the `req` or `res` key are reduced to the standard request fields and the response status code, but values under other keys, and `req` or `res` values logged outside an HTTP request (for example during WebSocket authentication), are logged in full, so treat log output as sensitive.

### Health

The service exposes `GET /health`, which checks memory, database connectivity, and agent state:

| Variable                          | Default | Description                                                       |
| --------------------------------- | ------- | ----------------------------------------------------------------- |
| `HEALTH_MEMORY_HEAP_THRESHOLD_MB` | `2048`  | Heap usage threshold above which `memory_heap` reports unhealthy. |
| `HEALTH_MEMORY_RSS_THRESHOLD_MB`  | `2048`  | RSS usage threshold above which `memory_rss` reports unhealthy.   |

Use `/health` as a Kubernetes readiness/liveness probe or a Compose healthcheck.

### Notification webhooks

When a user sets `messageDeliveryType` to `WebHook` on `PATCH /user`, the service treats the configured URL as untrusted egress. The URL is validated when it is saved, again before every notification, and once more against the resolved addresses immediately before the TCP connection (so a DNS answer that changes in between cannot redirect the request).

By default a webhook URL is accepted only when it:

- uses `https:` (see `WEBHOOK_ALLOW_HTTP`);
- carries no embedded credentials (`https://user:pass@host/`);
- does not use a reserved hostname (`localhost`, `metadata.google.internal`, `metadata.goog`, `kubernetes.default[.svc]`, or any `.local` / `.internal` / `.localhost` name);
- resolves exclusively to globally routable unicast addresses — loopback, private (RFC1918), carrier-grade NAT, link-local (including the `169.254.169.254` metadata endpoint), multicast, broadcast, documentation and other reserved ranges are rejected, for both IPv4 and IPv6.

Deliveries are additionally bounded: redirects are never followed, the response body is capped at 500 KiB, and each POST has a wall-clock deadline.

Webhook deliveries always connect directly to the validated address and ignore `HTTP_PROXY` / `HTTPS_PROXY` / `NODE_USE_ENV_PROXY`, because a proxy would resolve and connect to the destination outside the address policy. Deployments whose only internet egress is through an HTTP(S) proxy cannot deliver webhooks.

| Variable                          | Default | Description                                                                                                                     |
| --------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_ALLOW_HTTP`              | `false` | Set to `true` to accept plaintext `http://` callbacks. HTTPS-only otherwise.                                                    |
| `WEBHOOK_ALLOW_PRIVATE_ADDRESSES` | `false` | Set to `true` to allow loopback / private / reserved targets and internal hostnames. For local development, Docker and CI only. |
| `WEBHOOK_HTTP_TIMEOUT_MS`         | `10000` | Deadline for a single webhook POST, in milliseconds. Also caps the time spent resolving and connecting.                         |

`WEBHOOK_ALLOW_PRIVATE_ADDRESSES` only relaxes the address and hostname rules. The scheme rule, the credential check, the redirect prohibition, the timeout and the response size cap always apply.

To deliver notifications to a local sink or to a sibling Compose container, enable both settings, for example in `.env` (loaded by `yarn start` and used by `docker compose` for variable substitution):

```dotenv
WEBHOOK_ALLOW_HTTP=true
WEBHOOK_ALLOW_PRIVATE_ADDRESSES=true
```

For a one-off run, prefix the start command instead: `WEBHOOK_ALLOW_HTTP=true WEBHOOK_ALLOW_PRIVATE_ADDRESSES=true yarn start`.

A minimal local sink that accepts the notification POST and prints its body (the service must be able to reach it; with `yarn start` use `http://127.0.0.1:9999/` as the webhook URL):

```bash
python3 - <<'EOF'
from http.server import BaseHTTPRequestHandler, HTTPServer

class Sink(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        print(body.decode(), flush=True)
        self.send_response(204)
        self.end_headers()

HTTPServer(('127.0.0.1', 9999), Sink).serve_forever()
EOF
```

Webhook URLs stored before this policy existed are kept in the database as-is; there is no migration. A stored URL that violates the policy is not removed, but each delivery attempt is rejected and logged as `Notification delivery failed` with a `policy:<CODE>` reason. Users can restore delivery by saving a compliant URL via `PATCH /user`.
