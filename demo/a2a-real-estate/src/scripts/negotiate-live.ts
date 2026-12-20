/**
 * The live check of the seller agents: a scripted buyer negotiates one listing over A2A with the
 * demo buyer's strategy, and the price must be the one the two strategies arrive at offline.
 *
 * The buyer is the user's agent's own negotiator (src/user-agent/negotiator.ts), with one
 * difference: on `auth-required` it presents the mortgage pre-approval from the simulated holder,
 * not from Heka Wallet — a person presenting from a phone is the demo, this is the check.
 *
 * It prints the transcript and exits non-zero unless the outcome equals `simulateNegotiation` for
 * the listing (a deal at its price, or a walk-away when no deal is possible).
 *
 * Expects Heka, `yarn seed` and `yarn seller-agent`, all on the same `CHAIN_NETWORK`.
 *
 * Run: yarn negotiate:live [listingId]   (default mh-101)
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { AgentCard } from '@a2a-js/sdk'
import * as dotenv from 'dotenv'

import { staticRoot } from '../seed/static-root'
import { sellerTerms } from '../seller-agent/terms'
import { cardUrl, Seller, SELLERS } from '../shared/cast'
import { DEMO_BUYER_TERMS, simulateNegotiation } from '../shared/negotiation'
import { SimulatedWallet } from '../shared/simulated-wallet'
import { AuthorizationUpdate, negotiate, NegotiationOutcome } from '../user-agent/negotiator'

dotenv.config()

const LISTING_ID = process.argv[2] ?? 'mh-101'

const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`
const say = (who: 'buyer' | 'seller', line: string) => console.log(`  ${who.padEnd(6)}  ${line}`)

/**
 * The seller's card as the seed published it on the seller's site, read from the file. Whether the
 * card is the seller's own is what `yarn verify:live` checks; this script checks the negotiation.
 */
function publishedCard(seller: Seller): AgentCard {
  const file = resolve(staticRoot(), seller.domain, `.${new URL(cardUrl(seller)).pathname}`)
  return JSON.parse(readFileSync(file, 'utf8')) as AgentCard
}

async function main() {
  const seller = SELLERS.find((candidate) => candidate.listings.some((listing) => listing.id === LISTING_ID))
  const found = seller && sellerTerms(seller, LISTING_ID)
  if (!seller || !found) throw new Error(`no seller of the cast lists ${LISTING_ID}`)

  // The seller's private terms predict the outcome: a check may read them, a buyer never could.
  const expected = simulateNegotiation(found.terms, DEMO_BUYER_TERMS)
  console.log(`${seller.name}: ${found.listing.title} (${LISTING_ID}), asking ${usd(found.listing.askingPrice)}`)
  console.log(`buyer: target ${usd(DEMO_BUYER_TERMS.target)}, limit ${usd(DEMO_BUYER_TERMS.limit)}`)
  console.log(`expected: ${expected.moves.join(', ')}\n`)

  const wallet = new SimulatedWallet()
  await wallet.initialize()

  let authorization: AuthorizationUpdate | undefined
  let outcome: NegotiationOutcome
  try {
    const run = negotiate({
      card: publishedCard(seller),
      listing: found.listing,
      terms: DEMO_BUYER_TERMS,
      // A new context: the seller agent asks this run for the pre-approval again.
      contextId: '',
      present: async (request) => {
        say(
          'buyer',
          `presents ${authorization?.requested?.claims.join(', ') ?? 'the credential'} from the simulated holder`
        )
        await wallet.present(request)
      },
      onStep: (step) => {
        if (step.from === 'buyer') {
          say('buyer', step.move === 'walk-away' ? step.text : `${step.move} ${usd(step.amount ?? 0)}`)
        } else {
          say('seller', `${(step.taskState ?? '').padEnd(14)}  ${step.text}`)
        }
      },
      onAuthorization: (update) => {
        if (update.state !== authorization?.state) say('seller', `${'authorization'.padEnd(14)}  ${update.state}`)
        authorization = update
      },
    })
    outcome = await run.outcome
  } finally {
    await wallet.shutdown()
  }

  const result = authorization?.result
  if (result) {
    console.log(
      `\nauthorization: ${result.outcome}, issued by ${result.issuer}, disclosed ${JSON.stringify(result.claims)}`
    )
  }
  if (outcome.kind === 'agreed') console.log(`agreement: ${JSON.stringify(outcome.agreement)}`)

  const matches =
    expected.outcome === 'deal'
      ? outcome.kind === 'agreed' && outcome.agreement.price === expected.price
      : outcome.kind === 'no-deal'
  const described =
    outcome.kind === 'agreed'
      ? `a deal at ${usd(outcome.agreement.price)}`
      : outcome.kind === 'no-deal'
        ? 'no deal'
        : outcome.kind === 'failed'
          ? outcome.reason
          : 'cancelled'
  const wanted = expected.outcome === 'deal' ? `a deal at ${usd(expected.price)}` : 'no deal'
  if (!matches) {
    console.log(`\nRESULT: FAIL — ${described}, expected ${wanted}`)
    process.exit(1)
  }
  console.log(`\nRESULT: PASS — ${described}, as the strategies predict`)
  // The holder's and the client's connections may linger; the check is done.
  process.exit(0)
}

main().catch((error) => {
  console.error('[negotiate:live] FATAL', error?.response?.data ?? error?.message ?? error)
  process.exit(1)
})
