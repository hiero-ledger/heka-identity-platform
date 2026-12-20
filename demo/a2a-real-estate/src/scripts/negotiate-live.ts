/**
 * The live check of the seller agents: a scripted buyer negotiates one listing over A2A with the
 * demo buyer's strategy, and the price must be the one the two strategies arrive at offline.
 *
 *  - opens a task with an `open` move at the buyer's opening offer;
 *  - on `auth-required`, presents the mortgage pre-approval from the simulated holder, not from
 *    Heka Wallet — a person presenting from a phone is the demo, this is the check;
 *  - answers each counter with `buyerRespond`: an `offer` or an `accept` on the same task, or
 *    `tasks/cancel` when it walks away;
 *  - on `completed`, reads the agreement artifact.
 *
 * It prints the transcript and exits non-zero unless the outcome equals `simulateNegotiation` for
 * the listing (a deal at its price, or a walk-away when no deal is possible).
 *
 * Expects Heka, `yarn seed` and `yarn seller-agent`, all on the same `CHAIN_NETWORK`.
 *
 * Run: yarn negotiate:live [listingId]   (default mh-101)
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { AgentCard, Message, Role, SendMessageRequest } from '@a2a-js/sdk'
import { Client } from '@a2a-js/sdk/client'
import * as dotenv from 'dotenv'

import { staticRoot } from '../seed/static-root'
import { sellerTerms } from '../seller-agent/terms'
import { dataPart, dataPartValues, partsToText, stateName, textPart } from '../shared/a2a'
import { cardUrl, Seller, SELLERS } from '../shared/cast'
import {
  AGREEMENT_ARTIFACT,
  Agreement,
  buyerRespond,
  DEMO_BUYER_TERMS,
  NEGOTIATION_MEDIA_TYPE,
  NegotiationMove,
  parseMove,
  simulateNegotiation,
} from '../shared/negotiation'
import {
  AUTHORIZATION_PROGRESS_KEY,
  AuthorizationProgressMetadata,
  IN_TASK_OID4VP_EXTENSION_URI,
  InTaskOpenId4VpAuthorizationResult,
  InTaskOpenId4VpMessageMetadata,
} from '../shared/oid4vp-extension'
import { SimulatedWallet } from '../shared/simulated-wallet'
import { a2aClient } from '../user-agent/tasks'

dotenv.config()

const LISTING_ID = process.argv[2] ?? 'mh-101'
/** A bound on the exchange, well above the rounds any listing takes. */
const MAX_TURNS = 20

type Counter = Extract<NegotiationMove, { move: 'counter' }>

/** How one turn's stream ended, and what it carried. */
interface TurnEnd {
  state: string
  text: string
  counter?: Counter
  agreement?: Agreement
  authorization?: InTaskOpenId4VpAuthorizationResult
}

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

/** A buyer turn: a text for people and the move for the agent; follow-ups name the task. */
function buyerTurn(move: NegotiationMove, text: string, task?: { taskId: string; contextId: string }) {
  const message: Message = {
    messageId: randomUUID(),
    contextId: task?.contextId ?? '',
    taskId: task?.taskId ?? '',
    role: Role.ROLE_USER,
    parts: [textPart(text), dataPart(move, NEGOTIATION_MEDIA_TYPE)],
    metadata: undefined,
    extensions: [IN_TASK_OID4VP_EXTENSION_URI],
    referenceTaskIds: [],
  }
  const request: SendMessageRequest = { tenant: '', message, configuration: undefined, metadata: undefined }
  return request
}

/**
 * Stream one turn to its end: `input-required` or a final state (`auth-required` keeps the stream
 * open while the presentation is made).
 */
async function streamTurn(
  client: Client,
  request: SendMessageRequest,
  task: { taskId: string; contextId: string },
  wallet: SimulatedWallet
): Promise<TurnEnd> {
  let end: TurnEnd = { state: 'unknown', text: '' }
  for await (const response of client.sendMessageStream(request)) {
    const payload = response.payload
    if (payload?.$case === 'task') {
      task.taskId = payload.value.id
      task.contextId = payload.value.contextId
      continue
    }
    if (payload?.$case === 'artifactUpdate') {
      const artifact = payload.value.artifact
      if (artifact?.name === AGREEMENT_ARTIFACT) {
        end.agreement = dataPartValues(artifact.parts, 'application/json')[0] as Agreement | undefined
      }
      continue
    }
    if (payload?.$case !== 'statusUpdate') continue

    const status = payload.value.status
    const state = stateName(status?.state)
    const text = partsToText(status?.message?.parts)
    say('seller', `${state.padEnd(14)}  ${text}`)
    end = { ...end, state, text }

    const metadata = status?.message?.metadata
    const progress = metadata?.[AUTHORIZATION_PROGRESS_KEY] as AuthorizationProgressMetadata | undefined
    if (progress?.authorizationResult) end.authorization = progress.authorizationResult

    if (state === 'auth-required') {
      const extension = metadata?.[IN_TASK_OID4VP_EXTENSION_URI] as InTaskOpenId4VpMessageMetadata | undefined
      const authorizationRequest = extension?.authorizationRequest?.request_uri
      if (!authorizationRequest) throw new Error('auth-required without an authorization request')
      const requested = progress?.authorizationStatus?.requested
      say('buyer', `presents ${requested?.claims.join(', ') ?? 'the credential'} from the simulated holder`)
      await wallet.present(authorizationRequest)
    }
    if (state === 'input-required') {
      const move = parseMove(dataPartValues(status?.message?.parts, NEGOTIATION_MEDIA_TYPE)[0])
      end.counter = move?.move === 'counter' ? move : undefined
    }
  }
  return end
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

  const client = await a2aClient(publishedCard(seller))
  const wallet = new SimulatedWallet()
  await wallet.initialize()

  const task = { taskId: '', contextId: '' }
  let offer = DEMO_BUYER_TERMS.opening
  let request = buyerTurn(
    { move: 'open', listingId: LISTING_ID, amount: offer, currency: 'USD' },
    `We would like to buy ${LISTING_ID} and offer ${usd(offer)}.`
  )
  say('buyer', `open ${usd(offer)}`)

  let agreement: Agreement | undefined
  let walkedAway: string | undefined
  let failure: string | undefined
  try {
    for (let turn = 0; ; turn++) {
      if (turn === MAX_TURNS) {
        failure = `no agreement within ${MAX_TURNS} turns`
        break
      }
      const end = await streamTurn(client, request, task, wallet)
      if (end.state === 'completed') {
        agreement = end.agreement
        if (!agreement) failure = 'completed without an agreement artifact'
        if (end.authorization) {
          const { outcome, issuer, claims } = end.authorization
          console.log(`\nauthorization: ${outcome}, issued by ${issuer}, disclosed ${JSON.stringify(claims)}`)
        }
        break
      }
      if (end.state !== 'input-required' || !end.counter) {
        failure = `the task ended ${end.state}${end.text ? `: ${end.text}` : ''}`
        break
      }

      const decision = buyerRespond(DEMO_BUYER_TERMS, offer, end.counter)
      if (decision.kind === 'walk-away') {
        say('buyer', `walks away: ${decision.reason}`)
        const cancelled = await client.cancelTask({ tenant: '', id: task.taskId, metadata: undefined })
        say('seller', stateName(cancelled.status?.state))
        walkedAway = decision.reason
        break
      }
      if (decision.kind === 'offer') offer = decision.amount
      say('buyer', `${decision.kind} ${usd(decision.amount)}`)
      request = buyerTurn(
        { move: decision.kind, amount: decision.amount, currency: 'USD' },
        decision.kind === 'accept' ? `We accept ${usd(decision.amount)}.` : `We can offer ${usd(decision.amount)}.`,
        task
      )
    }
  } catch (error) {
    // Do not leave the seller agent waiting out its timeout for a buyer that is gone.
    if (task.taskId) {
      await client.cancelTask({ tenant: '', id: task.taskId, metadata: undefined }).catch(() => undefined)
    }
    throw error
  } finally {
    await wallet.shutdown()
  }

  if (agreement) console.log(`agreement: ${JSON.stringify(agreement)}`)
  const matches =
    !failure &&
    (expected.outcome === 'deal' ? agreement?.price === expected.price : walkedAway !== undefined && !agreement)
  const outcome = agreement ? `a deal at ${usd(agreement.price)}` : walkedAway ? 'no deal' : failure
  const wanted = expected.outcome === 'deal' ? `a deal at ${usd(expected.price)}` : 'no deal'
  if (!matches) {
    console.log(`\nRESULT: FAIL — ${outcome}, expected ${wanted}`)
    process.exit(1)
  }
  console.log(`\nRESULT: PASS — ${outcome}, as the strategies predict`)
  // The holder's and the client's connections may linger; the check is done.
  process.exit(0)
}

main().catch((error) => {
  console.error('[negotiate:live] FATAL', error?.response?.data ?? error?.message ?? error)
  process.exit(1)
})
