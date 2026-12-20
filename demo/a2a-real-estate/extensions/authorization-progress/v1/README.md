# Authorization progress metadata, version 1

|                |                                                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identifier     | `https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/extensions/authorization-progress/v1`                                     |
| Kind           | A2A message metadata key, used beside the OID4VP In-Task Authorization extension                                                                                 |
| Defined by     | the A2A real estate demo of Heka Identity Platform                                                                                                               |
| Implementation | [`src/shared/oid4vp-extension.ts`](../../../src/shared/oid4vp-extension.ts), [`src/shared/authorization-result.ts`](../../../src/shared/authorization-result.ts) |

The requirements of this version do not change; a different set gets a new identifier. The key words MUST, MUST NOT, SHOULD and MAY are to be read as described in RFC 2119 and RFC 8174.

## Purpose

The [OID4VP In-Task Authorization extension](https://github.com/a2aproject/experimental-ext-oid4vp-auth) (v1) has an agent pause a task in `auth-required` with an `authorizationRequest`. It defines nothing after that: no progress, no result. A client that wants to tell its user what is asked, that the wallet has picked up the request, and what was verified has two other ways to find out, and both are wrong:

- fetching the `request_uri` itself, which moves the verifier's session to `RequestUriRetrieved` and spoils the signal it wanted to read;
- reading the verifier's session, which belongs to the relying party.

So the relying party reports progress and outcome in-band, under this key, and the extension's own key carries only what the extension defines.

## Where it is carried

In the `metadata` of the task's status messages, from the agent that asked for the authorization:

| Task state      | Members                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth-required` | `authorizationStatus`, next to `authorizationRequest` under the In-Task Authorization extension's key                                                        |
| `working`       | `authorizationStatus`, when the verifier's session reaches `RequestUriRetrieved` and `ResponseVerified` while the agent waits; other states are not reported |
| `completed`     | `authorizationResult` with `outcome: "authorized"`, on the task that ran the authorization                                                                   |
| `failed`        | `authorizationResult` with `outcome: "denied"`                                                                                                               |

```json
"metadata": {
  "https://github.com/a2aproject/experimental-ext-oid4vp-auth/tree/main/v1": {
    "authorizationRequest": { "client_id": "did:indybesu:testnet:0x…", "request_uri": "openid4vp://?…" }
  },
  "https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/extensions/authorization-progress/v1": {
    "authorizationStatus": {
      "sessionId": "5f0c…",
      "state": "RequestCreated",
      "expiresAt": "2026-12-21T10:03:00.000Z",
      "requested": {
        "purpose": "Show a pre-approved mortgage before the price negotiation",
        "credentialType": "urn:heka:real-estate:mortgage-pre-approval:v1",
        "claims": ["pre_approved", "lender", "valid_until"]
      }
    }
  }
}
```

## Members

`authorizationStatus`:

| Member      | Meaning                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionId` | The verifier's session id, so the status and the result of one request can be matched.                                                                    |
| `state`     | The verifier session's state as the verifier reports it: `RequestCreated`, `RequestUriRetrieved`, `ResponseVerified`, or another of its states.           |
| `expiresAt` | When the agent stops waiting and fails the task: the agent's own deadline, which may differ from the verifier session's lifetime.                         |
| `requested` | What is asked, in plain fields: `purpose`, `credentialType` (the credential type, a `vct` for SD-JWT VC) and `claims` (the claim paths, joined with `.`). |

`authorizationResult`:

| Member           | Meaning                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionId`      | As above.                                                                                                                             |
| `outcome`        | `authorized` or `denied`.                                                                                                             |
| `reason`         | With `denied`: why, for people.                                                                                                       |
| `claims`         | With `authorized` only: the claims the holder disclosed, read from the disclosures. Never sent with `denied`: nothing was authorized. |
| `issuer`         | The credential's issuer.                                                                                                              |
| `holder`         | The holder binding the presentation was verified with.                                                                                |
| `credentialType` | The presented credential's type.                                                                                                      |
| `status`         | The token status list check that was made: `uri`, `idx`, `revoked`, `checkedAt`. With `denied`, only when the reason is a revocation. |
| `vpToken`        | The presentation as verified, so the client can keep or check the holder's own signature over the claims.                             |
| `verifiedAt`     | When the relying party verified it.                                                                                                   |

Every member except `sessionId` and `outcome` is optional: a denial before anything was presented (the agent's timeout, for one) carries only `reason`.

## Rules

- The relying party decides; this metadata reports the decision. A client MUST NOT treat a task as authorized because of anything here other than the agent going on with the task.
- A client that does not know this key ignores it, as A2A metadata allows; the task works without it.
- The `status` claim of a credential is set by its issuer and is not selectively disclosable. It is reported as the check that was made, under `status`, and never among the disclosed `claims`.

## References

- A2A Protocol 1.x: tasks, `auth-required`, message metadata.
- [OID4VP In-Task Authorization extension, v1](https://github.com/a2aproject/experimental-ext-oid4vp-auth/tree/main/v1).
- OpenID for Verifiable Presentations 1.0 (DCQL, `vp_token`).
