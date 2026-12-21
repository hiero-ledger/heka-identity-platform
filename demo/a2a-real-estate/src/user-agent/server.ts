/**
 * The user's agent: chat sessions behind an HTTP API, and the chat page.
 *
 * Each session is a `ChatSession` (src/user-agent/chat/session.ts); the page sends the user's
 * messages and decisions, and follows the session's events as server-sent events. The agent
 * verifies every catalog entry itself, against the registrar it trusts, before it reads a
 * seller's listings or negotiates with its agent; the registry only answers the search.
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import * as dotenv from 'dotenv'
import express, { Request, Response } from 'express'

import { AuditLog } from '../core/audit'
import { LISTINGS_EXTENSION } from '../core/profiles'
import { VerifierOptions } from '../core/verify'
import { loadState } from '../seed/state'
import { REGISTRAR } from '../shared/cast'
import { createVerifierAgent, verifierDependencies, VerifierAgent } from '../shared/credential-verifier'
import { listenOrExit } from '../shared/listen'
import { milliseconds } from '../shared/pace'
import { fetchAuthoritativeEntry } from '../shared/publisher-catalog'
import { SimulatedWallet } from '../shared/simulated-wallet'
import { demoFetch } from '../shared/sites-fetch'
import { ChatDependencies, ChatError, ChatSession } from './chat/session'
import { createLlm, Llm, llmConfigFromEnv } from './llm'
import { createNarrator, readCriteriaWithLlm } from './narrator'
import { negotiate } from './negotiator'
import { registryUrlFromEnv, searchRegistry } from './registry-client'

dotenv.config()

const PORT = Number(process.env.USER_AGENT_PORT ?? 4000)
const REGISTRY_URL = registryUrlFromEnv()
const WEB_DIST = resolve(__dirname, '..', '..', 'web', 'dist')
const HEARTBEAT_MS = 15_000
/** A listings document is a short list of houses; anything far larger is not one. */
const MAX_LISTINGS_BYTES = 256 * 1024

/** `true` or `false` exactly: a typo must not switch the simulated holder on or off silently. */
function flag(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[name]
  if (value === undefined || value === '' || value === 'false') return false
  if (value === 'true') return true
  throw new Error(`${name} must be true or false, not "${value}"`)
}

/** Reaches the sellers' sites with their development certificate, and the registry directly; bounded. */
const fetchFn = demoFetch()

async function fetchListings(url: string): Promise<unknown> {
  const response = await fetchFn(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const text = await response.text()
  if (text.length > MAX_LISTINGS_BYTES) throw new Error('the document is too large')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('the document is not JSON')
  }
}

async function main() {
  const state = loadState()
  if (!state.registrarDid) throw new Error('no seed state for this CHAIN_NETWORK: run `yarn seed` first')
  const simulatedHolder = flag('SIMULATED_HOLDER')
  // For recordings: the agent writes each message and works on each card at least this long, and
  // waits this long before each answer to a seller agent, so people watching can follow.
  const chatPaceMs = milliseconds('CHAT_PACE_MS')
  const negotiationPaceMs = milliseconds('NEGOTIATION_PACE_MS')

  const llmConfig = llmConfigFromEnv()
  const llm: Llm | undefined = llmConfig ? await createLlm(llmConfig) : undefined
  const narrator = createNarrator(llm)
  const audit = new AuditLog()

  /** Brought up once, on first use; a failed start is forgotten so the next verification retries. */
  let verifierReady: Promise<VerifierAgent> | undefined
  const verifierOptions = async (): Promise<VerifierOptions> => {
    if (!verifierReady) {
      const agent = createVerifierAgent()
      verifierReady = agent.initialize().then(
        () => agent,
        (error: unknown) => {
          verifierReady = undefined
          throw error
        }
      )
    }
    const agent = await verifierReady
    // Read per use: `yarn seed --reset` mints a new registrar, and a cached one would refuse everyone.
    const registrarDid = loadState().registrarDid
    if (!registrarDid) throw new Error('no seed state for this CHAIN_NETWORK: run `yarn seed` first')
    return {
      trustedIssuers: [registrarDid],
      // The listings URL is what the agent reads houses from, so the seller must have signed it.
      requiredExtensions: [LISTINGS_EXTENSION],
      ...verifierDependencies(agent),
      fetchFn,
    }
  }

  /** The development holder, brought up on its first presentation. Never created unless switched on. */
  let wallet: SimulatedWallet | undefined
  const presentSimulated = simulatedHolder
    ? async (request: string) => {
        wallet ??= new SimulatedWallet()
        await wallet.present(request)
      }
    : undefined

  const dependencies: ChatDependencies = {
    registry: REGISTRY_URL,
    registrar: REGISTRAR.name,
    search: (text) => searchRegistry(REGISTRY_URL, text, fetchFn),
    fetchEntry: (publisher, identifier, version) => fetchAuthoritativeEntry(publisher, identifier, version, fetchFn),
    verifierOptions,
    fetchListings,
    negotiate: (options) => negotiate({ ...options, paceMs: negotiationPaceMs }),
    narrator,
    readCriteria: llm ? (text) => readCriteriaWithLlm(llm, text) : undefined,
    presentSimulated,
    audit,
    paceMs: chatPaceMs,
  }

  const sessions = new Map<string, ChatSession>()

  const app = express()
  app.disable('x-powered-by')
  app.use(express.json())

  const session = (req: Request, res: Response): ChatSession | undefined => {
    const found = sessions.get(String(req.params.id))
    if (!found) res.status(404).json({ error: 'unknown session' })
    return found
  }

  /** Answer a chat request: accepted at once, the work streams as events; a refusal gets its status. */
  const accept = (res: Response, start: () => Promise<void>) => {
    try {
      // The session reports its own failures as chat events; this only keeps a stray rejection visible.
      start().catch((error: unknown) => console.error('[user-agent]', (error as Error)?.message ?? error))
      res.status(202).json({ ok: true })
    } catch (error) {
      if (error instanceof ChatError) res.status(error.status).json({ error: error.message })
      else res.status(500).json({ error: (error as Error).message })
    }
  }

  const text = (value: unknown) => (typeof value === 'string' ? value : '')

  app.post('/api/sessions', (_req, res) => {
    const id = randomUUID()
    sessions.set(id, new ChatSession(dependencies))
    res.status(201).json({ sessionId: id })
  })

  /** Every event so far, then the live ones; the page folds them by id, so a replay after a reconnect is harmless. */
  app.get('/api/sessions/:id/events', (req, res) => {
    const chat = session(req, res)
    if (!chat) return
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      // Proxies that buffer would hold the QR card back until the task ends.
      'x-accel-buffering': 'no',
    })
    res.flushHeaders()
    const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    for (const event of chat.events()) send(event)
    const unsubscribe = chat.subscribe(send)
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), HEARTBEAT_MS)
    req.on('close', () => {
      clearInterval(heartbeat)
      unsubscribe()
    })
  })

  app.post('/api/sessions/:id/messages', (req, res) => {
    const chat = session(req, res)
    if (chat) accept(res, () => chat.message(text(req.body?.text)))
  })

  app.post('/api/sessions/:id/pick', (req, res) => {
    const chat = session(req, res)
    if (chat) accept(res, () => chat.pick(text(req.body?.identifier), text(req.body?.listingId)))
  })

  app.post('/api/sessions/:id/agreement', (req, res) => {
    const chat = session(req, res)
    const action = text(req.body?.action)
    if (chat) accept(res, () => chat.agreement(text(req.body?.negotiationId), action as 'prepare' | 'another'))
  })

  app.post('/api/sessions/:id/present-simulated', (req, res) => {
    // Absent, not forbidden: without the flag this endpoint does not exist.
    if (!simulatedHolder) {
      res.status(404).json({ error: 'the simulated holder is off (SIMULATED_HOLDER=true turns it on)' })
      return
    }
    const chat = session(req, res)
    if (chat) accept(res, () => chat.presentSimulated(text(req.body?.negotiationId)))
  })

  app.post('/api/sessions/:id/cancel', (req, res) => {
    const chat = session(req, res)
    if (chat) accept(res, () => chat.cancel(text(req.body?.negotiationId)))
  })

  app.get('/api/config', (_req, res) => {
    res.json({
      registrar: { name: REGISTRAR.name, did: loadState().registrarDid },
      simulatedHolder,
      llm: Boolean(llm),
    })
  })

  app.get('/api/audit', (_req, res) => {
    res.json({ events: audit.list() })
  })

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'unknown endpoint' })
  })

  // The chat page, built by `yarn web:build`; every other path is the page's own.
  app.use(express.static(WEB_DIST))
  app.use((req, res) => {
    if (req.method !== 'GET') {
      res.status(404).end()
      return
    }
    const index = resolve(WEB_DIST, 'index.html')
    if (!existsSync(index)) {
      res.status(503).type('text/plain').send('The chat page is not built yet: run `yarn web:build`, then reload.')
      return
    }
    res.sendFile(index)
  })

  listenOrExit(app, PORT, 'user-agent', () => {
    console.log(`[user-agent] on http://localhost:${PORT}`)
    console.log(`[user-agent] trusted registrar: ${REGISTRAR.name}, ${state.registrarDid}`)
    console.log(`[user-agent] registry: ${REGISTRY_URL}`)
    console.log(`[user-agent] language model: ${llmConfig ? llmConfig.model : 'none (templates and rules)'}`)
    if (chatPaceMs) console.log(`[user-agent] chat paced: ${chatPaceMs} ms for each message and card`)
    if (negotiationPaceMs) console.log(`[user-agent] negotiation paced: ${negotiationPaceMs} ms before each answer`)
    if (simulatedHolder)
      console.log('[user-agent] simulated holder ON: presentations from it are labelled as simulated')
    if (!existsSync(WEB_DIST)) console.log('[user-agent] the chat page is not built: run `yarn web:build`')
  })

  // Start the verifier now rather than on the first search, which is the first thing an audience sees.
  verifierOptions().catch((error: unknown) =>
    console.warn(`[user-agent] verifier not ready yet: ${(error as Error).message}; the first verification retries`)
  )
}

main().catch((error: unknown) => {
  console.error('[user-agent] FATAL', (error as Error)?.message ?? error)
  process.exit(1)
})
