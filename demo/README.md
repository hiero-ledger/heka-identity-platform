# Heka Identity Platform Demos

This folder contains a collection of demo applications / setups showcasing relevant and promising decentralized identity use cases implemented with the Heka Identity Platform.
Each demo provides a practical example of how to leverage the platform's components and supported standards to solve real-world identity challenges.

Please note that the provided demo code is not intended for production usage (see `Disclaimer` section in specific demo READMEs, where present).

## Available Demos

- [Agent-to-Agent (A2A) + OID4VP integration](./a2a-oid4vp): Demonstrates how an AI agent can request additional authentication from a user using the OID4VP protocol, leverages Heka Identity Platform as Verifiable Credentials Wallet and Verifier.
- [AI + Identity: verified discovery and VC-based authorization for A2A](./a2a-real-estate): A user's agent buys a house: it verifies the seller agents it finds in an ARD registry (DIDs on Hedera or Indy Besu linked to the sellers' domains, signed AI Catalog entries, a registrar's revocable credential), then negotiates over A2A once the buyer presents a mortgage pre-approval from Heka Wallet with OID4VP.
