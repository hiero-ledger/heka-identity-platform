/**
 * What the user's agent says, and how it reads the task: the only two places a language model is
 * allowed in.
 *
 * Every message is a template filled from facts the code computed. With a model configured, the
 * template is rephrased, and the rephrasing is used only if it keeps every number of the template
 * verbatim and adds none: a price, a count or a limit is never the model's. On a dropped or invented
 * number, an error or a timeout, the template is said as is, so a take reads the same with or
 * without a model.
 *
 * The model may also read the task into criteria; the chat session uses its answer only if
 * `validCriteria` accepts it, and falls back to the rule-based reader otherwise.
 */

import { Llm } from './llm'

export type Narration =
  | { kind: 'ask-criteria'; missing: string[] }
  | { kind: 'criteria-conflict'; target: number; limit: number }
  | { kind: 'task-set' }
  | { kind: 'searching' }
  | { kind: 'no-results' }
  | { kind: 'verifying'; results: number; registrar: string }
  | { kind: 'verified'; verified: number; refused: number }
  | { kind: 'none-verified'; refused: number }
  | { kind: 'pick'; houses: number; sellers: number }
  | { kind: 'no-match' }
  | {
      kind: 'negotiating'
      seller: string
      title: string
      askingPrice: number
      opening: number
      target: number
      limit: number
    }
  | { kind: 'no-longer-verified'; seller: string; verdict: string; detail: string }
  | { kind: 'authorization'; seller: string; credential: string }
  | { kind: 'agreed'; seller: string; title: string; price: number }
  | { kind: 'no-deal'; title: string; reason: string }
  | { kind: 'failed'; title: string; reason: string }
  | { kind: 'cancelled'; title: string }
  | { kind: 'draft'; title: string; price: number }
  | { kind: 'another' }

export interface Narrator {
  say(narration: Narration): Promise<string>
}

/** How long a model may take before the template is used instead. */
export const LLM_TIMEOUT_MS = 5_000

export const usd = (amount: number) => `${amount.toLocaleString('en-US')} USD`

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** "a", "a and b", "a, b and c". */
function list(items: string[]): string {
  if (items.length < 2) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

export function template(narration: Narration): string {
  switch (narration.kind) {
    case 'ask-criteria':
      return `To start, tell me ${list(narration.missing)}.`
    case 'criteria-conflict':
      return (
        `Your target of ${usd(narration.target)} is above the most you would pay, ${usd(narration.limit)}. ` +
        'What are your target price and your limit?'
      )
    case 'task-set':
      return 'I am working on the task above. Pick a house when the list is ready, or start a new chat for another task.'
    case 'searching':
      return 'I am searching the discovery registry for real estate seller agents.'
    case 'no-results':
      return 'The registry returned no real estate seller agents, so there is nobody to negotiate with.'
    case 'verifying':
      return (
        `The registry returned ${plural(narration.results, 'seller agent')}. Its scores are relevance, not trust, ` +
        `so I am verifying each entry's attestation myself, against the registrar I trust: ${narration.registrar}.`
      )
    case 'verified':
      return (
        `${plural(narration.verified, 'seller')} verified, ${narration.refused} refused. ` +
        "I am reading the verified sellers' listings and keeping the houses that fit your criteria."
      )
    case 'none-verified':
      return `None of the ${plural(narration.refused, 'seller')} could be verified, so I will not use any of them.`
    case 'pick':
      return (
        `${plural(narration.houses, 'house')} from ${plural(narration.sellers, 'verified seller')} ` +
        `${narration.houses === 1 ? 'matches' : 'match'} your criteria. Pick one, and I will negotiate its price.`
      )
    case 'no-match':
      return 'None of the verified sellers lists a house that matches your criteria.'
    case 'negotiating':
      return (
        `I am opening a price negotiation with ${narration.seller} for the ${narration.title}, listed at ` +
        `${usd(narration.askingPrice)}. I start at ${usd(narration.opening)}, aim for ${usd(narration.target)} ` +
        `and will not go above ${usd(narration.limit)}.`
      )
    case 'no-longer-verified':
      return (
        `I checked ${narration.seller} again before engaging it, and it is no longer verified ` +
        `(${narration.verdict}: ${narration.detail}). I will not negotiate with it; pick another house.`
      )
    case 'authorization':
      return (
        `${narration.seller} asks for proof of a pre-approved mortgage before it negotiates. ` +
        `Scan the QR code with Heka Wallet and share your ${narration.credential}.`
      )
    case 'agreed':
      return (
        `Agreed: the ${narration.title} from ${narration.seller} at ${usd(narration.price)}. ` +
        'Shall I prepare the agreement, or negotiate another house?'
      )
    case 'no-deal':
      return `No deal on the ${narration.title}: ${narration.reason}. You can pick another house.`
    case 'failed':
      return `The negotiation for the ${narration.title} ended without a deal: ${narration.reason}. You can pick another house.`
    case 'cancelled':
      return `I cancelled the negotiation for the ${narration.title}. You can pick another house.`
    case 'draft':
      return (
        `Here is the summary to prepare the agreement from: the ${narration.title} at ${usd(narration.price)}. ` +
        'It is a summary, not a legal document.'
      )
    case 'another':
      return 'Pick another house from the list above, and I will negotiate its price.'
  }
}

/** The numbers in a text, without thousands separators: "168,000" and "168000" are the same number. */
export function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((number) => number.replace(/,(?=\d{3}\b)/g, '')))
}

/** Whether a rephrasing keeps every number of the template and adds none. */
export function keepsNumbers(templateText: string, rephrased: string): boolean {
  const wanted = numbersIn(templateText)
  const found = numbersIn(rephrased)
  return [...wanted].every((number) => found.has(number)) && [...found].every((number) => wanted.has(number))
}

/** Run `work` with an abort signal that fires after `ms`; rejects at the deadline whatever `work` does. */
export async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(`no answer within ${ms} ms`))
    }, ms)
  })
  try {
    return await Promise.race([work(controller.signal), deadline])
  } finally {
    clearTimeout(timer)
  }
}

const PHRASING_SYSTEM =
  "You write the chat messages of a user's AI agent that buys a house for the user and negotiates its price. " +
  'Rewrite the message you are given in one or two short, friendly sentences in English. ' +
  'Keep every number exactly as written and every name as written; add no facts, numbers, names or advice. ' +
  'Answer with the message only.'

/** Templates only: what the agent says without a model. */
export const templateNarrator: Narrator = { say: async (narration) => template(narration) }

export function createNarrator(
  llm?: Llm,
  options: { timeoutMs?: number; log?: (line: string) => void } = {}
): Narrator {
  if (!llm) return templateNarrator
  const timeoutMs = options.timeoutMs ?? LLM_TIMEOUT_MS
  const log = options.log ?? ((line: string) => console.warn(`[narrator] ${line}`))
  return {
    async say(narration) {
      const text = template(narration)
      try {
        const answer = await withTimeout(
          (signal) => llm.complete({ system: PHRASING_SYSTEM, prompt: text, signal }),
          timeoutMs
        )
        const rephrased = answer.trim().replace(/^["“]|["”]$/g, '')
        if (rephrased && rephrased.length <= 2 * text.length + 80 && keepsNumbers(text, rephrased)) return rephrased
        log(`${narration.kind}: the rephrasing changed a number or ran long; using the template`)
      } catch (error) {
        log(`${narration.kind}: ${(error as Error).message}; using the template`)
      }
      return text
    },
  }
}

const CRITERIA_SYSTEM =
  "Read a house buyer's task into a JSON object with exactly these members: " +
  'minFloors (integer: the minimum number of floors), minFloorArea (number: the minimum area of each floor in ' +
  'square meters), target (number: the target price in whole USD), limit (number: the most the buyer will pay, ' +
  'in whole USD). 150K means 150000. Use null for anything the task does not say. Answer with the JSON object only.'

/**
 * The model's reading of the task, or undefined when it gave no JSON object. Not validated here:
 * the caller uses it only if `validCriteria` accepts it.
 */
export async function readCriteriaWithLlm(
  llm: Llm,
  text: string,
  timeoutMs = LLM_TIMEOUT_MS
): Promise<Record<string, unknown> | undefined> {
  const answer = await withTimeout(
    (signal) => llm.complete({ system: CRITERIA_SYSTEM, prompt: text, signal }),
    timeoutMs
  )
  const json = /\{[\s\S]*\}/.exec(answer)?.[0]
  if (!json) return undefined
  try {
    const value = JSON.parse(json) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const { minFloors, minFloorArea, target, limit } = value as Record<string, unknown>
    return { minFloors, minFloorArea, target, limit }
  } catch {
    return undefined
  }
}
