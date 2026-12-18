# Heka Wallet

This folder contains Heka Wallet based on [OWF Bifold](https://github.com/openwallet-foundation/bifold-wallet) and [DSR SSI Toolkit](https://en.dsr-corporation.com/news/decentralized-digital-wallet-and-toolkit/).

This wallet serves as a reference implementation of identity mobile wallet that supports Hiero/Hedera DID and AnonCreds Method, leveraging [Hedera module for OWF Credo](https://github.com/openwallet-foundation/credo-ts/tree/main/packages/hedera).
To explore and test Heka Wallet features, you can use [public DSR Agency Demo](https://ssi-agency.dsr-corporation.com) or deploy Heka Identity Service locally.

The project is a monorepo that contains [main app](./app) and separate [feature packages](./packages) that enable modular architecture.

## Capabilities

Heka Wallet acts as a Verifiable Credentials Holder — it receives, stores, and presents credentials.

- **Credential formats:** IETF SD-JWT VC, Hyperledger AnonCreds (legacy Indy and W3C representations).
- **Issuance protocols:** OpenID4VCI, DIDComm v2 (Aries Issue Credential v2).
- **Presentation protocols:** OpenID4VP, DIDComm v2 (Aries Present Proof v2).
- **DID methods — create:** `did:key`, `did:peer`, `did:jwk`, `did:hedera`.
- **DID methods — resolve:** `did:web`, `did:key`, `did:peer`, `did:jwk`, `did:hedera`, `did:indybesu`.
- **Mediation:** DIDComm message pickup via a configurable mediator, see [DIDComm Mediator](../mediator) for self-hosted option.
- **Optional integrations (feature-flagged):**
  - Passkey-based wallet backup (`ENABLE_WALLET_BACKUP`).
  - External OAuth-based authentication (`ENABLE_EXTERNAL_AUTH`).
  - Public DIDComm invitation (`ENABLE_PUBLIC_INVITATION`).

## Prerequisites

- **Node.js** — version that supports Corepack (Node 22 LTS recommended).
- **Yarn 4** via Corepack — this monorepo pins `yarn@4.16.0` in `package.json`. Enable Corepack so the correct Yarn version runs automatically:

  ```bash
  corepack enable
  corepack prepare yarn@4.16.0 --activate
  ```

  Without this, the system Yarn 1.x may run instead and produce unexpected lockfile behavior.

- **Android**: Android Studio with the Android SDK plus an emulator or a physical Android device.
- **iOS**: macOS with Xcode (matching iOS SDK for the target device) and CocoaPods.
- A reachable **DIDComm Mediator** for inbound DIDComm messages. See the [DIDComm Mediator setup](../mediator/README.md).
- A reachable **Heka Identity Service** (or compatible backend) for issuance / verification flows. See the [Identity Service setup guide](../heka-identity-service/docs/setup.md). To expose a local instance to a wallet running on a phone, see [Local Configuration for Heka Wallet Integration](../heka-identity-service/docs/local-config-for-heka-wallet-integration.md).

> First `yarn install` pulls Credo, AnonCreds, and React Native native dependencies. Expect 5–10 minutes and ~1.5 GB on disk.

## Install Dependencies

```
yarn install
```

### Additional Step for iOS — Install Native Dependencies (CocoaPods)
```
cd app/ios
pod install
```

## Configuration

The wallet is configured via environment variables loaded by [`react-native-config`](https://github.com/luggit/react-native-config). Set them in an `.env` file at the wallet root (`heka-wallet/app/.env`) before running the app.

> **Note on defaults.** Several variables fall back to **shared development values** committed in source — most notably the Hedera operator key, the Indy Besu signing key and RPC URL, and the agency / backup endpoint URLs. These defaults are convenient for local exploration but **must be replaced** for any non-trivial use, especially when handling credentials with real-world value.

### DIDComm

| Variable              | Required    | Default   | Description                                                                                                                                                                                       |
|-----------------------|-------------|-----------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `MEDIATOR_URL`        | Recommended | _(unset)_ | DIDComm mediator invitation URL. Required for inbound DIDComm (or `MEDIATOR_PUBLIC_DID`). See [DIDComm Mediator](../mediator/README.md) for how to run one and get the URL.                       |
| `MEDIATOR_PUBLIC_DID` | No          | _(unset)_ | Public DID of a DIDComm mediator (e.g. `did:web:...`), used as an implicit invitation. For third-party mediators that publish a DID instead of an invitation URL. Ignored if `MEDIATOR_URL` is set. |

Set one of `MEDIATOR_URL` or `MEDIATOR_PUBLIC_DID`. If both are set, `MEDIATOR_URL` is used and a warning is logged.

The mediator setup does not fail wallet initialization. While the mediator is not set up yet, the wallet waits on startup for one setup attempt: up to ~20 s (~35 s with a short invitation URL without `oob`, `c_i` or `d_m`, or with a `MEDIATOR_PUBLIC_DID` resolved over the network with cached resolution, such as `did:web` or `did:hedera`) if the mediator is reachable but slow to respond.
If the mediator is not reachable (e.g. the device is offline), the wallet starts right away and keeps retrying the mediator setup in background.
Until the mediator is set up, inbound DIDComm messages are not received.

Connections created before the mediator is set up (e.g. while the mediator is unavailable and the wallet is still retrying) have no mediator routing, and they don't receive inbound DIDComm messages even after the mediator is connected.
To fix it, create the connection again (scan the invitation again) once the mediator is set up.

If the mediator is not reachable on the first launch, the wallet's public DID is created without mediator routing, and DIDComm messages sent to that DID are not received.
OpenID4VC flows are not affected.

With `ENABLE_PUBLIC_INVITATION`, the public invitation is created only after the mediator is set up (on startup or later, when the background setup succeeds), and it always uses mediator routing.
If no mediator is configured (neither `MEDIATOR_URL` nor `MEDIATOR_PUBLIC_DID` is set), the public invitation is not created.

### Hedera

| Variable              | Default                   | Description                                                                        |
|-----------------------|---------------------------|------------------------------------------------------------------------------------|
| `HEDERA_OPERATOR_ID`  | _(committed dev account)_ | Hedera testnet operator account ID (`0.0.<num>`). **Replace for non-trivial use.** |
| `HEDERA_OPERATOR_KEY` | _(committed dev key)_     | DER-encoded Ed25519 operator private key. **Replace for non-trivial use.**         |

See the [Hedera Integration guide](../heka-identity-service/docs/hedera.md) for guidance on obtaining your own operator credentials.

### Backup and Agency Endpoints

| Variable              | Default                                                | Description                                                                                                                        |
|-----------------------|--------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------|
| `WALLET_PROVIDER_URL` | `https://backup.ssi-agency.dsr-corporation.com/api/v1` | Wallet backup endpoint. The default points to a third-party hosted instance — replace with your own deployment for production use. |
| `AGENCY_PROVIDER_URL` | `https://api.ssi-agency.dsr-corporation.com`           | Default agency endpoint for issuance / verification flows. Same caveat as above.                                                   |

### Trust Sources

The wallet learns X.509 trust anchors from signed trust lists at startup: ETSI TS 119 602 Lists of Trusted Entities (LoTEs), each published as a compact JAdES signature, signed with ES256 or ES384 and carrying the signer's chain in `x5c`. As in the EU reference wallet, no list is privileged by code; each is pinned to its own signer certificates and vouches only for its role and, when classified, for the attestation types it lists. Configuration-supplied static anchors remain as the fallback for unclassified types.

| Variable                              | Default                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|---------------------------------------|-----------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `HEKA_SERVICE_ROOT_CERTIFICATE`       | _(unset)_                         | Heka identity-service root CA (base64 DER or PEM, from `GET /x509/signers/root-certificate`). Pins the signer of the default Heka trust lists and anchors the SD-JWT VC `x5c` issuer chain and the request-signer / access-certificate chain for attestation types no source classifies. Unset = the default sources are skipped.                                                                                                                                         |
| `TRUST_SOURCES`                       | _(the two Heka lists, see below)_ | JSON array of trust lists: `[{ "id", "role": "credential-issuer" \| "access-certificate-authority", "url", "pinnedSigners": ["<base64 DER>"], "classification"?: { "docTypes"?: [], "vcts"?: [] }, "followPointers"?: false }]`. Replaces the defaults entirely. A classified attestation type (mdoc `docType` / SD-JWT `vct`) is trusted **only** through the sources classifying it — not through unclassified sources and not through the static sets below; unclassified sources cover the remaining types of their role. Invalid JSON or an unparsable pinned signer is logged at startup and yields no sources. |
| `TRUSTED_MDOC_ISSUER_CERTIFICATES`    | _(unset)_                         | Static mdoc **issuer** anchors (base64 DER, comma-separated; PEM accepted) that apply next to the learned ones for `docType`s no trust source classifies. Only for an issuer that publishes no trust list — tenant issuers are learned from the Heka scheme list.                                                                                                                                                                                                         |
| `TRUSTED_REQUEST_SIGNER_CERTIFICATES` | _(unset)_                         | Static OpenID4VP request-signer anchors of a verifier outside the Heka service root: its request-signing **leaf** or its **CA** (base64 DER). A Heka identity service's request signers are leaves under its service root, which anchors them for both `x509_hash` and `x509_san_dns` without this variable. Same format as above.                                                                                                                                        |

Default sources (when `TRUST_SOURCES` is unset): `<AGENCY_PROVIDER_URL>/trust-list/eaa-providers` (role `credential-issuer`) and `<AGENCY_PROVIDER_URL>/trust-list/wrpac-providers` (role `access-certificate-authority`), both pinned to `HEKA_SERVICE_ROOT_CERTIFICATE` and unclassified; without `AGENCY_PROVIDER_URL` they are those of the default agency above. Further lists are added with `TRUST_SOURCES`: their URLs, their `pinnedSigners` and, for a list that is authoritative for some attestation types (PID or PuB-EAA providers, for example), those types as `classification`. A pinned signer is either the list's signer itself or a CA above a signer that carries the trusted list signing extended key usage of ETSI TS 119 612 (`id-tsl-kp-tslSigning`, `0.4.0.2231.3.0`): a list is accepted only when its signer is one of the pinned certificates or chains to one and carries that key usage, so another certificate under a pinned CA (such as a tenant's SD-JWT VC issuer certificate under the Heka service root) signs no list. The wallet can't use a list signed with an RSA key, which the European Commission's lists are, or a list whose signature has no `x5c`.

A list must be a valid LoTE (`@owf/eudi-lote`'s validation, in its compat mode), and only its services of the source's role give anchors: for `credential-issuer` the types `http://uri.etsi.org/19602/SvcType/PID/Issuance`, `http://uri.etsi.org/19602/SvcType/PubEAA/Issuance` and `http://uri.etsi.org/TrstSvc/Svctype/EAA` (the type of the issuer entries in Heka's own lists), for `access-certificate-authority` `http://uri.etsi.org/19602/SvcType/WRPAC/Issuance`, each without a `ServiceStatus` or with one ending in `/granted` or `/notified`. A list past its `NextUpdate` (plus 5 minutes of grace) counts as absent: a fetched one is refused, a cached one is not loaded, and the anchors it gave end at that time. A fetched list whose `LoTESequenceNumber` dropped below the last accepted one is refused as a replay. A refused list leaves the previous anchors in place until they end. The app refreshes the sources at start, every 24 hours while it runs, and before it requests the credentials of an offer, so that an issuer added to a list since the last refresh is known; that last refresh is skipped when the sources were refreshed within the last minute, waits at most 3 s, and never fails the offer, which goes on with the anchors the wallet has. The signed lists are cached on device after each successful refresh and re-verified on load (same pins, same checks), so trust is in place right after unlock and in the Digital Credentials API overlay, which runs in its own runtime: it loads the cache and awaits one network refresh, bounded to 3 s, only when a source has no usable cache. Nothing is bundled in code: a build trusts exactly the anchors its trust sources publish plus, for unclassified attestation types, the two static sets above, both empty by default. Every certificate value is validated at startup; an invalid one is logged as a trust-configuration error and contributes nothing.

### Indy Besu

| Variable                                       | Default                      | Description                                                                                                 |
|------------------------------------------------|------------------------------|-------------------------------------------------------------------------------------------------------------|
| `INDY_BESU_RPC_URL`                            | `http://192.168.1.145:8545/` | EVM RPC endpoint. The committed default is a development LAN address — set explicitly for any deployed use. |
| `INDY_BESU_DID_REGISTRY_CONTRACT_ADDRESS`      | `0x…3333`                    | DID registry contract address.                                                                              |
| `INDY_BESU_SCHEMA_REGISTRY_CONTRACT_ADDRESS`   | `0x…5555`                    | Schema registry contract address.                                                                           |
| `INDY_BESU_CRED_DEF_REGISTRY_CONTRACT_ADDRESS` | `0x…4444`                    | Credential definition registry contract address.                                                            |
| `INDY_BESU_SIGNER_PRIVATE_KEY`                 | _(committed dev key)_        | Private key used to sign Indy Besu transactions. **Replace for non-trivial use.**                           |

### Authentication

| Variable             | Default                         | Description                                                                                                                      |
|----------------------|---------------------------------|----------------------------------------------------------------------------------------------------------------------------------|
| `OAUTH_STORE_CONFIG` | _(built-in placeholder values)_ | JSON-encoded OAuth client configuration (client ID, redirect URL, scopes, endpoints). Required when `ENABLE_EXTERNAL_AUTH=true`. |

The value must be a single line of JSON: react-native-config reads `.env` line by line on both platforms. The dev Keycloak in `heka-sso-service` ships a ready-made `heka-wallet` realm and client; see [its README](../heka-sso-service/keycloak/README.md#what-the-heka-wallet-realm-contains) for the matching `OAUTH_STORE_CONFIG` value and the `adb reverse` step needed on Android.

### Feature Flags

| Variable                    | Effect when set to `'true'`                                                                                                                |
|-----------------------------|--------------------------------------------------------------------------------------------------------------------------------------------|
| `ENABLE_EXTERNAL_AUTH`      | Enable OAuth-based external authentication.                                                                                                |
| `ENABLE_WALLET_BACKUP`      | Enable passkey-based wallet backup. Falls back to disabled on devices that don't support passkeys.                                         |
| `ENABLE_PUBLIC_INVITATION`  | Expose a public DIDComm invitation surface on this wallet.                                                                                 |
| `ENABLE_EXAMPLE_CREDENTIAL` | **Inverted semantics** — set to `'true'` to **disable** the bundled example credential. Default behaviour includes the example credential. |

## Run Checks

- TypeScript check
```shell
yarn typecheck
```

- ESLint
```shell
yarn lint
```

- Tests
```shell
yarn test
```

- Device e2e tests (Android, Maestro): see [Device E2E Tests (Maestro)](./docs/e2e-maestro.md)

## Run the App

Note that it's strongly recommended to use a physical device instead of emulator.

#### Android 
```shell
yarn run:android
```

#### iOS

Requires MacOS with installed XCode (including iOS SDK version compatible with the device).
Please note that you may need to configure XCode project for your environment (personal developer account for signing, etc.).

```shell
yarn run:ios 
```

## Create App Bundle

### Android

- It's recommended to use GitHub CI/CD pipelines to create app bundles
- Currently, both debug and release build require `VERSION` environment variable to be set
  - See version-related scripts in [app package.json](./app/package.json)
- For release build you need to provide a keystore for Google Play upload. This can be done via following environment variables:
  - `UPLOAD_KEYSTORE_PATH`
  - `UPLOAD_KEYSTORE_PASSWORD`
  - `UPLOAD_KEY_ALIAS`
  - `UPLOAD_KEY_PASSWORD`

#### Scripts
- Bundle debug
```shell
yarn bundle-app:android:debug
```

- Bundle release
```shell
yarn bundle-app:android:release
```

### iOS

- It's recommended to use XCode to build and distribute iOS bundles
- To sign bundles, you must be added to Apple Development team and granted access to the app
- iOS bundles can be created manually by using `Product -> Archive` command in XCode
  - See [related XCode docs section](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases#Create-an-archive-of-your-app)
  - You can change build configuration (release/debug) for archiving the app (using `Edit scheme` option for app target)
  - App bundle (archive) created in XCode can be validated to meet distribution requirements or distributed right away (`Distribute App` and `Validate App` options in an archive list)
  - Please note that for internal TestFlight-only builds you need to use `Custom` validation/distribution settings and check `TestFlight internal testing only`

#### Bundle for Development

Development bundle can be created and signed using Development Provision profile created by XCode automated signing.

See [Distributing your app to registered devices](http://developer.apple.com/documentation/xcode/distributing-your-app-to-registered-devices)

#### Bundle for App Store/TestFlight Distribution

To sign bundles for App Store/TestFlight distribution, you'll need to import a provisioning key, certificate and profile:
1. Create or get corresponding files from your Apple Developer account/team
   - `.p12` file - private key used for signing
   - `.cer` file - public distribution certificate
   - `.mobileprovision` file - provisioning profile
2. Import key and certificate into you MacOS Keychain (should work out-of-box since `Keychain Access` app is used to open `.p12` and `.cer` files by default)
3. In XCode, find `Signing (Release)` setting in app target, select `Import profile...` option and choose app `.mobileprovision` file
4. Make sure that you're able to create a release app bundle using `Archive` command in XCode
 