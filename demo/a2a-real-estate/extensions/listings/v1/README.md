# Listings extension, version 1

|                |                                                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identifier     | `https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/extensions/listings/v1`                                        |
| Kind           | AI Catalog entry extension: a key of the entry's `extensions` object                                                                                  |
| Defined by     | the A2A real estate demo of Heka Identity Platform                                                                                                    |
| Implementation | [`src/shared/listings.ts`](../../../src/shared/listings.ts), [`src/core/trust-manifest.ts`](../../../src/core/trust-manifest.ts) (`extensionBinding`) |

The requirements of this version do not change; a different set gets a new identifier. The key words MUST, MUST NOT, SHOULD and MAY are to be read as described in RFC 2119 and RFC 8174.

## Purpose

A seller agent's catalog entry describes the agent. The houses it sells change far more often than the agent does, so they are not in the entry or the agent card: the entry names a listings document, and the seller signs that name.

## The extension value

```json
"extensions": {
  "https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/extensions/listings/v1": {
    "url": "https://maple-homes.example/listings.json"
  }
}
```

`url` MUST be an `https` URL of the listings document. This version does not require it to be on the publisher origin; the demo's sellers publish it there.

## Signing

The publisher's trust manifest selects the extension in its signed subject, under the same key, with the digest AI Catalog's Extension Digest Verification defines: a hash of the RFC 8785 (JCS) form of the extension's value in AI Catalog's Digest Format (`sha256`, `sha384` or `sha512`; the demo publishes `sha256`).

```json
"subject": {
  "extensionDigests": {
    "https://github.com/hiero-ledger/heka-identity-platform/tree/main/demo/a2a-real-estate/extensions/listings/v1": "sha256:…"
  }
}
```

What is signed is the URL, not the document: the seller can update its listings without signing a new release of its entry.

A consumer that reads listings MUST require the binding to verify. In the demo's verdicts, an extension the publisher's manifest does not select is `RELEASE_NOT_COVERED`; a value that does not match its digest, or cannot be checked against it, is `DIGEST_MISMATCH`. The consumer then reads the URL from the verified value only, never from a registry's search result or another part of the entry.

## The listings document

A JSON object:

| Member      | Requirement                                                           |
| ----------- | --------------------------------------------------------------------- |
| `seller`    | The seller's name, for display. Not checked.                          |
| `updatedAt` | RFC 3339 timestamp of the document, for display. Not checked.         |
| `listings`  | An array of listings. Listing ids MUST be unique within the document. |

Each listing:

| Member        | Requirement                                                                              |
| ------------- | ---------------------------------------------------------------------------------------- |
| `id`          | A non-empty string; what a negotiation names.                                            |
| `title`       | A non-empty string.                                                                      |
| `address`     | A string.                                                                                |
| `floorAreas`  | A non-empty array of positive numbers: the area of each floor in m², ground floor first. |
| `askingPrice` | A positive integer, in whole units of `currency`.                                        |
| `currency`    | `USD` in this version.                                                                   |
| `description` | A string.                                                                                |

A consumer refuses the whole document at the first listing that breaks a rule, or at a repeated id, rather than guessing what a missing floor or price means. It keeps only the members above. The demo refuses documents over 256 KiB.

```json
{
  "seller": "Maple Homes",
  "updatedAt": "2026-12-20T17:43:00.000Z",
  "listings": [
    {
      "id": "mh-101",
      "title": "Two-storey family house",
      "address": "12 Linden Lane",
      "floorAreas": [82, 78],
      "askingPrice": 189000,
      "currency": "USD",
      "description": "Four bedrooms, a fenced garden and a garage."
    }
  ]
}
```

## Security considerations

- **The document itself is not signed.** The signed URL proves where the publisher keeps its listings; what is served there is protected by TLS on that URL only. Whoever controls the publisher's web server can change the listings, but not the URL the entry names, the agent card or the registration.
- **Listings are offers, not facts.** A consumer still negotiates with the seller's agent, which checks each listing id against its own records.

## References

- AI Catalog at [`579333fa`](https://github.com/Agent-Card/ai-catalog/blob/579333fa30f843e7573deab9e2b2aa6b1b28f2a2/specification/ai-catalog.md): Extensions (Format and Key Naming), Extension Digest Verification, Digest Format.
- RFC 8785 (JCS).
