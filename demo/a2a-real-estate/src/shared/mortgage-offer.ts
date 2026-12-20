/**
 * The buyer's mortgage pre-approval, offered by the bank. The seed prints the offer for Heka Wallet;
 * the simulated holder claims its own. Heka gives each issued credential its own status list entry.
 *
 * Every claim is selectively disclosable: the seller agent asks for whether the mortgage is
 * pre-approved, by whom and until when, and the amount stays with the buyer.
 */

import { BANK, MORTGAGE_VCT } from './cast'
import { IssuanceOfferCredential, IssuanceOfferResponse } from './identity-service'

export const MORTGAGE_CLAIMS = ['pre_approved', 'lender', 'valid_until', 'max_loan_amount', 'currency'] as const

/** The slice of the Identity Service client this needs; narrow so it is testable offline. */
export interface MortgageOfferIssuer {
  createIssuanceOffer(publicIssuerId: string, credentials: IssuanceOfferCredential[]): Promise<IssuanceOfferResponse>
}

/** The credential's claims; valid for half a year from `now`. */
export function mortgageClaims(now: Date): Record<(typeof MORTGAGE_CLAIMS)[number], unknown> {
  const validUntil = new Date(now.getTime() + 183 * 24 * 3600 * 1000).toISOString().slice(0, 10)
  return { pre_approved: true, lender: BANK.name, valid_until: validUntil, max_loan_amount: 180_000, currency: 'USD' }
}

export async function createMortgageOffer(
  bank: MortgageOfferIssuer,
  bankDid: string,
  now = new Date()
): Promise<string> {
  const { credentialOffer } = await bank.createIssuanceOffer(bankDid, [
    {
      format: 'vc+sd-jwt',
      credentialSupportedId: BANK.configurationId,
      issuer: { method: 'did', did: bankDid },
      payload: { vct: MORTGAGE_VCT, ...mortgageClaims(now) },
      disclosureFrame: { _sd: [...MORTGAGE_CLAIMS] },
    },
  ])
  return credentialOffer
}
