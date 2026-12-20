/**
 * A wallet-free way to run the authorization step.
 *
 * The demo's real story is a buyer presenting a mortgage pre-approval from Heka Wallet on a phone.
 * That needs a device (or an emulator) and a person, which is fine for a live demo and awkward for
 * everything else — development, review, CI, a colleague who wants to see it in two minutes.
 *
 * So the demo also ships a simulated holder: the same Credo stack, the same OID4VP exchange,
 * the same credential — just driven in-process instead of by a thumb. It is clearly labelled
 * as simulated wherever it is offered, because who presented the credential is exactly the
 * thing this demo is about.
 *
 * What it does NOT do is bypass anything: the presentation is real, the verifier checks it
 * normally, and a revoked credential is refused here exactly as it would be from the phone.
 */

import * as dotenv from 'dotenv'

import { BANK } from './cast'
import { claimCredentialOffer, createHolderAgent, HolderAgent, storeCredential } from './holder'
import { identityServiceFor } from './identity-service'
import { createMortgageOffer, MortgageOfferIssuer } from './mortgage-offer'
import { loadState, seedFingerprint } from '../seed/state'

dotenv.config()

export class SimulatedWallet {
  private agent: HolderAgent | undefined
  /** Memoized: two first presentations at once wait for one start instead of racing two. */
  private ready: Promise<HolderAgent> | undefined
  /** The seed the held credential was minted from (`seedFingerprint`). */
  private mintedFor: string | undefined

  /** `bank` is the bank's Heka client: the pre-approval is offered from the bank's own wallet. */
  public constructor(private readonly bank: MortgageOfferIssuer = identityServiceFor('bank')) {}

  /**
   * Bring up the holder and put a mortgage pre-approval in it. A failed start is forgotten, so the
   * next presentation tries again rather than failing for good.
   */
  public initialize(): Promise<HolderAgent> {
    this.ready ??= this.start().catch(async (error: unknown) => {
      await this.shutdown()
      throw error
    })
    return this.ready
  }

  /**
   * A fresh offer is minted rather than reusing the one `yarn seed` printed: that one is for
   * the phone, and a pre-authorized code is single-use.
   */
  private async start(): Promise<HolderAgent> {
    const state = loadState()
    if (!state.bankDid) {
      throw new Error('no seed state — run `yarn seed` first')
    }

    const agent = createHolderAgent('simulated-wallet')
    this.agent = agent
    await agent.initialize()

    const credentialOffer = await createMortgageOffer(this.bank, state.bankDid)
    const compact = await claimCredentialOffer(agent, credentialOffer)
    await storeCredential(agent, compact)
    this.mintedFor = seedFingerprint(state)
    console.log(`[wallet] simulated holder ready, holding a ${BANK.credentialName} from ${BANK.name}`)
    return agent
  }

  /** Resolve an OID4VP request and present the mortgage pre-approval against its DCQL query. */
  public async present(authorizationRequest: string): Promise<void> {
    // After `yarn seed --reset` the held credential names a lender nobody trusts any more.
    if (this.mintedFor && this.mintedFor !== seedFingerprint(loadState())) {
      console.log('[wallet] the seed changed since the credential was minted; minting a fresh one')
      await this.shutdown()
    }
    const agent = await this.initialize()

    const resolved = await agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    // The seller agents ask with DCQL (OID4VP 1.0); Presentation Exchange requests are out of scope here.
    const queryResult = resolved.dcql?.queryResult
    if (!queryResult) {
      throw new Error('the verifier did not ask with a DCQL query, the only kind this simulated wallet answers')
    }
    if (!queryResult.can_be_satisfied) {
      throw new Error('the simulated wallet holds no credential matching the request')
    }

    // One credential per query, chosen by Credo; the holder has exactly one pre-approval.
    const credentials = agent.openid4vc.holder.selectCredentialsForDcqlRequest(queryResult)
    await agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolved.authorizationRequestPayload,
      dcql: { credentials },
    })

    console.log('[wallet] simulated presentation submitted')
  }

  public async shutdown(): Promise<void> {
    const agent = this.agent
    this.agent = undefined
    this.ready = undefined
    this.mintedFor = undefined
    await agent?.shutdown().catch(() => undefined)
  }
}
