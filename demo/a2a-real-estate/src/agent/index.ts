/**
 * Entry point of the Acme Invoice Agent — an A2A server whose sensitive step requires a verifiable
 * authorization from a human, over the published OID4VP In-Task Auth extension. The executor is in
 * ./executor.ts; this file reads the environment, mounts the A2A routes and listens.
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

import { identityServiceFromEnv } from '../shared/identity-service'
import { listenOrExit } from '../shared/listen'
import { agentCard, InvoiceAgentExecutor } from './executor'
import { AgentState } from './state'

dotenv.config()

const PORT = Number(process.env.ACME_AGENT_PORT ?? 10003)
/**
 * Advertised in the agent card, which is what A2A clients actually connect to — so it must be
 * reachable from the client, not just from here (they are different hosts under Docker).
 */
const PUBLIC_URL = process.env.ACME_AGENT_PUBLIC_URL ?? `http://localhost:${PORT}/`
/** Long enough for a human to pick up a phone, scan and consent. */
const AUTHORIZATION_TIMEOUT_MS = Number(process.env.AGENT_AUTH_TIMEOUT_MS ?? 180_000)

async function main() {
  const identityService = identityServiceFromEnv()
  const state = new AgentState()

  const executor = new InvoiceAgentExecutor(identityService, state, {
    authorizationTimeoutMs: AUTHORIZATION_TIMEOUT_MS,
  })
  await executor.initialize()

  const handler = new DefaultRequestHandler(
    agentCard(PUBLIC_URL),
    new InMemoryTaskStore() as TaskStore,
    executor,
    new DefaultExecutionEventBusManager()
  )
  const app = express()
  app.use(express.json())
  app.use(`/${AGENT_CARD_PATH}`, agentCardHandler({ agentCardProvider: handler }))
  app.use('/', jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }))

  listenOrExit(app, PORT, 'agent', () => {
    console.log(`[agent] Acme Invoice Agent on http://localhost:${PORT}`)
    console.log(`[agent] agent card: http://localhost:${PORT}/${AGENT_CARD_PATH}`)
  })
}

main().catch((error) => {
  console.error('[agent] FATAL', error?.response?.data ?? error?.message ?? error)
  process.exit(1)
})
