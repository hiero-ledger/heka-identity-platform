/**
 * Entry point of the seller agents: one A2A server per seller of the cast, each on its own port with
 * its own executor and its own Heka wallet, so each seller verifies presentations under its own
 * verifier DID. The executor is in ./executor.ts; this file mounts the A2A routes and listens.
 */

import express from 'express'

import { AGENT_CARD_PATH } from '@a2a-js/sdk'
import {
  DefaultExecutionEventBusManager,
  DefaultRequestHandler,
  InMemoryTaskStore,
  TaskStore,
} from '@a2a-js/sdk/server'
import { agentCardHandler, jsonRpcHandler, UserBuilder } from '@a2a-js/sdk/server/express'
import * as dotenv from 'dotenv'

import { agentUrl, Seller, SELLERS } from '../shared/cast'
import { identityServiceFor } from '../shared/identity-service'
import { listenOrExit } from '../shared/listen'
import { milliseconds } from '../shared/pace'
import { sellerAgentCard } from '../shared/seller-card'
import { SellerAgentExecutor } from './executor'

dotenv.config()

/** Long enough for a human to pick up a phone, scan and consent. */
const AUTHORIZATION_TIMEOUT_MS = Number(process.env.AGENT_AUTH_TIMEOUT_MS ?? 180_000)
/** For recordings: each seller agent waits this long before it answers, so the exchange can be followed. */
const PACE_MS = milliseconds('NEGOTIATION_PACE_MS')

async function startSellerAgent(seller: Seller): Promise<void> {
  const executor = new SellerAgentExecutor(seller, identityServiceFor(seller.party), {
    authorizationTimeoutMs: AUTHORIZATION_TIMEOUT_MS,
    paceMs: PACE_MS,
  })
  await executor.initialize()

  // The card the seed published on the seller's site; the URL in it is what A2A clients connect to.
  const card = sellerAgentCard(seller, agentUrl(seller))
  const handler = new DefaultRequestHandler(
    card,
    new InMemoryTaskStore() as TaskStore,
    executor,
    new DefaultExecutionEventBusManager()
  )
  const app = express()
  app.use(express.json())
  app.use(`/${AGENT_CARD_PATH}`, agentCardHandler({ agentCardProvider: handler }))
  app.use('/', jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }))

  const label = `seller-agent ${seller.key}`
  listenOrExit(app, seller.agentPort, label, () => {
    console.log(`[${label}] ${card.name} on http://localhost:${seller.agentPort}, card names ${agentUrl(seller)}`)
  })
}

async function main() {
  // One after another: a first start prepares the seller's Heka wallet, which writes DIDs to the
  // ledger, and the Identity Service's Indy Besu writes through one endorser do not run concurrently.
  for (const seller of SELLERS) await startSellerAgent(seller)
  if (PACE_MS) console.log(`[seller-agent] negotiation paced: ${PACE_MS} ms before each answer`)
}

main().catch((error) => {
  console.error('[seller-agent] FATAL', error?.response?.data ?? error?.message ?? error)
  process.exit(1)
})
