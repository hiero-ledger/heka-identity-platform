# Indy Besu DID method for Credo (copy)

A copy of the `did:indybesu` parts of the Identity Service's Indy Besu module, so this demo can
create, update and resolve `did:indybesu` DIDs in its own Credo agents. The ledger client it
builds on, `indybesu-vdr`, is the WebAssembly package in [`../../../vendor/indy-besu-vdr-pkg`](../../../vendor/indy-besu-vdr-pkg),
also copied as is.

Source: `heka-identity-service/src/common/indy-besu-vdr` and `heka-identity-service/indy-besu-vdr-pkg`
on `main` at `3bcb24ed` (both last changed in `02d24dc3`).

Kept: the DID registrar and resolver, the DID type mapping, the signer, the `IndyDidRegistry`
contract and its ABI. Left out: the schema and credential definition registries and the AnonCreds
registry, which the demo does not use, and the tests.

Changed:

- `IndyBesuModule` registers only the DID registry, as an instance: tsx emits no decorator
  metadata, so tsyringe could not inject the ledger client into an `@injectable()` constructor. The
  decorators are removed with it.
- `endorserPrivateKey` is optional, so a resolver-only agent needs no key; creating a DID without
  one fails with a message saying so.
