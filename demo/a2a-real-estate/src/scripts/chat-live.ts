/**
 * The live check of the user's agent, at its API: the demo task from a new chat to a prepared
 * agreement, as the page drives it.
 *
 *  - a new session, its events followed as server-sent events;
 *  - the demo task: three sellers VERIFIED and the suspended one REVOKED, and the houses mh-101,
 *    mh-102 and rr-201 to pick from;
 *  - a pick of mh-101, presented with the simulated holder (not Heka Wallet: this is the check);
 *  - the agreement at 168,000 USD, then "Prepare the agreement".
 *
 * It prints the transcript and exits non-zero on any mismatch.
 *
 * Expects the whole stack on one `CHAIN_NETWORK`: Heka, `yarn seed`, `yarn sites`, `yarn registry`,
 * `yarn seller-agent`, and `SIMULATED_HOLDER=true yarn user-agent`.
 *
 * Run: yarn chat:live
 */

import * as dotenv from 'dotenv'

import type { ChatEvent } from '../user-agent/chat/events'

dotenv.config()

const BASE = process.env.USER_AGENT_URL ?? `http://localhost:${process.env.USER_AGENT_PORT ?? 4000}`
const DEMO_TASK =
  'Find a house currently for sale with 2 floors, at least 75 square meters each. ' +
  'Negotiate the price: target budget 150K$, max acceptable price 175K$.'
const EXPECTED_MATCHES = ['mh-101', 'mh-102', 'rr-201']
const SUSPENDED_PUBLISHER = 'sunset-estates.example'
const PICK = 'mh-101'
const EXPECTED_PRICE = 168_000

class Mismatch extends Error {}

type Of<K extends ChatEvent['kind']> = Extract<ChatEvent, { kind: K }>

const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`

/** One transcript line per event, or per change worth reading; a negotiation prints its new steps. */
function lines(event: ChatEvent, previous: ChatEvent | undefined): string[] {
  switch (event.kind) {
    case 'user-message':
      return [`user       ${event.text}`]
    case 'agent-message':
      return previous ? [] : [`agent      ${event.text}`]
    case 'criteria': {
      const c = event.criteria
      return [
        `criteria   ${c.minFloors} floors of at least ${c.minFloorArea} m², target ${usd(c.target)}, limit ${usd(c.limit)} (read by ${event.readBy})`,
      ]
    }
    case 'search':
      return [
        `search     ${event.results.length} results from ${event.registry} (relevance, not trust): ` +
          event.results.map((result) => `${result.publisher} ${result.score}`).join(', '),
      ]
    case 'verification':
      return event.state === 'pending'
        ? []
        : [
            `verify     ${String(event.verdict).padEnd(22)} ${event.seller}` +
              (event.evidence?.failureDetail ? `: ${event.evidence.failureDetail}` : ''),
          ]
    case 'listings':
      return [
        `listings   ${event.pickable ? 'pickable' : 'closed'}: ` +
          event.groups
            .map(
              (group) =>
                `${group.seller} [${group.listings
                  .filter((l) => l.matches)
                  .map((l) => l.id)
                  .join(', ')}]`
            )
            .join('; ') +
          (event.withoutMatches.length ? `; without a match: ${event.withoutMatches.join('; ')}` : ''),
      ]
    case 'negotiation': {
      const known = previous?.kind === 'negotiation' ? previous.steps.length : 0
      const steps = event.steps.slice(known).map((step) => {
        const amount = step.amount !== undefined ? `  [${usd(step.amount)}${step.final ? ', final' : ''}]` : ''
        return `${step.from === 'buyer' ? 'buyer' : 'seller'}      ${step.text}${amount}`
      })
      const state =
        previous?.kind === 'negotiation' && previous.state === event.state ? [] : [`negotiate  ${event.state}`]
      return [...steps, ...state]
    }
    case 'authorization':
      return previous?.kind === 'authorization' && previous.state === event.state && previous.source === event.source
        ? []
        : [
            `auth       ${event.state}${event.source ? ` (${event.source})` : ''}${event.result?.reason ? `: ${event.result.reason}` : ''}`,
          ]
    case 'agreement':
      return [
        `agreement  ${usd(event.agreement.price)} for ${event.agreement.listingId}${event.actionable ? '' : ' (answered)'}`,
      ]
    case 'agreement-draft':
      return [`draft      ${event.agreement.title} at ${usd(event.agreement.price)}, seller ${event.agreement.seller}`]
    case 'error':
      return [`ERROR      ${event.message}`]
  }
}

/** The session's events as the page sees them: folded by id, with a wait for a condition on them. */
class Stream {
  private readonly byId = new Map<string, ChatEvent>()
  private readonly order: string[] = []
  private changed: () => void = () => undefined
  private readonly controller = new AbortController()
  private failure?: Error

  public async open(sessionId: string): Promise<void> {
    const response = await fetch(`${BASE}/api/sessions/${sessionId}/events`, {
      headers: { accept: 'text/event-stream' },
      signal: this.controller.signal,
    })
    if (!response.ok || !response.body) throw new Error(`events: HTTP ${response.status}`)
    void this.read(response.body).catch((error: Error) => {
      if (this.controller.signal.aborted) return
      this.failure = new Error(`the event stream broke: ${error.message}`)
      this.changed()
    })
  }

  private async read(body: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (data) this.receive(JSON.parse(data) as ChatEvent)
      }
    }
  }

  private receive(event: ChatEvent): void {
    const previous = this.byId.get(event.id)
    if (!previous) this.order.push(event.id)
    this.byId.set(event.id, event)
    for (const line of lines(event, previous)) console.log(`  ${line}`)
    this.changed()
  }

  public all<K extends ChatEvent['kind']>(kind: K): Array<Of<K>> {
    return this.order.map((id) => this.byId.get(id) as ChatEvent).filter((e): e is Of<K> => e.kind === kind)
  }

  /** Resolves with the first truthy answer of `find`; fails on a chat error, a broken stream or the timeout. */
  public until<T>(what: string, timeoutMs: number, find: () => T | undefined): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Mismatch(`no ${what} within ${timeoutMs / 1000} s`)), timeoutMs)
      const check = () => {
        const error = this.all('error')[0]
        const failure = this.failure ?? (error && new Mismatch(`the chat reported an error: ${error.message}`))
        if (failure) {
          clearTimeout(timer)
          reject(failure)
          return
        }
        try {
          const found = find()
          if (found === undefined) return
          clearTimeout(timer)
          resolve(found)
        } catch (error) {
          clearTimeout(timer)
          reject(error)
        }
      }
      this.changed = check
      check()
    })
  }

  public close(): void {
    this.controller.abort()
  }
}

async function call(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const answer = (await response.json().catch(() => ({}))) as { error?: string }
  if (!response.ok) throw new Mismatch(`${path}: HTTP ${response.status} ${answer.error ?? ''}`.trim())
  return answer
}

async function main(): Promise<void> {
  const config = (await call('/api/config')) as { registrar: { name: string; did?: string }; simulatedHolder: boolean }
  console.log(`user agent: ${BASE}, trusts ${config.registrar.name} (${config.registrar.did})`)
  if (!config.simulatedHolder) {
    throw new Mismatch('the simulated holder is off: start the user agent with SIMULATED_HOLDER=true')
  }

  const { sessionId } = (await call('/api/sessions', {})) as { sessionId: string }
  const stream = new Stream()
  await stream.open(sessionId)
  console.log(`session ${sessionId}\n`)

  try {
    await call(`/api/sessions/${sessionId}/messages`, { text: DEMO_TASK })
    const listings = await stream.until('pickable listings', 180_000, () =>
      stream.all('listings').find((event) => event.pickable)
    )

    const verdicts = stream.all('verification').map((event) => ({
      verdict: event.verdict,
      publisher: event.evidence?.publisherDomain ?? event.identifier,
    }))
    const verified = verdicts.filter((v) => v.verdict === 'VERIFIED').length
    const revoked = verdicts.filter((v) => v.verdict === 'REVOKED')
    if (verified !== 3 || revoked.length !== 1 || verdicts.length !== 4) {
      throw new Mismatch(`verdicts ${JSON.stringify(verdicts)}, expected three VERIFIED and one REVOKED`)
    }
    if (revoked[0].publisher !== SUSPENDED_PUBLISHER) {
      throw new Mismatch(`${revoked[0].publisher} is REVOKED, expected ${SUSPENDED_PUBLISHER}`)
    }
    const matches = listings.groups.flatMap((group) => group.listings.filter((l) => l.matches).map((l) => l.id))
    if ([...matches].sort().join() !== [...EXPECTED_MATCHES].sort().join()) {
      throw new Mismatch(`matching houses ${matches.join(', ')}, expected ${EXPECTED_MATCHES.join(', ')}`)
    }

    const group = listings.groups.find((candidate) => candidate.listings.some((l) => l.id === PICK))
    await call(`/api/sessions/${sessionId}/pick`, { identifier: group?.identifier, listingId: PICK })
    const request = await stream.until('authorization request', 120_000, () =>
      stream.all('authorization').find((event) => event.state === 'requested')
    )
    await call(`/api/sessions/${sessionId}/present-simulated`, { negotiationId: request.negotiationId })

    const agreement = await stream.until('agreement', 240_000, () => {
      const ended = stream.all('negotiation').find((event) => !['running', 'continued', 'agreed'].includes(event.state))
      if (ended) throw new Mismatch(`the negotiation ended ${ended.state}`)
      return stream.all('agreement')[0]
    })
    if (agreement.agreement.price !== EXPECTED_PRICE) {
      throw new Mismatch(`agreed at ${usd(agreement.agreement.price)}, expected ${usd(EXPECTED_PRICE)}`)
    }
    const authorization = stream.all('authorization')[0]
    if (authorization?.state !== 'authorized' || authorization.source !== 'simulated') {
      throw new Mismatch(
        `the authorization is ${authorization?.state} (${authorization?.source}), expected authorized (simulated)`
      )
    }

    await call(`/api/sessions/${sessionId}/agreement`, { negotiationId: agreement.negotiationId, action: 'prepare' })
    await stream.until('agreement draft', 30_000, () => stream.all('agreement-draft')[0])
  } finally {
    stream.close()
  }

  console.log(
    `\nRESULT: PASS — ${PICK} agreed at ${usd(EXPECTED_PRICE)} after a verified discovery and a simulated presentation`
  )
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    const mismatch = error instanceof Mismatch
    console.log(`\nRESULT: FAIL — ${(error as Error)?.message ?? error}`)
    if (!mismatch) console.error(error)
    process.exit(1)
  }
)
