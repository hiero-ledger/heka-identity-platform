import { describe, expect, it, vi } from 'vitest'

import { validCriteria } from '../criteria'
import { Llm } from '../llm'
import { createNarrator, keepsNumbers, Narration, readCriteriaWithLlm, template, templateNarrator } from '../narrator'

const AGREED: Narration = {
  kind: 'agreed',
  seller: 'Maple Homes Ltd',
  title: 'Two-storey family house',
  price: 168_000,
}

const model = (answer: string | (() => Promise<string>)): Llm & { complete: ReturnType<typeof vi.fn> } => ({
  complete: vi.fn(typeof answer === 'string' ? async () => answer : answer),
})

describe('templates', () => {
  it('fill every narration from its facts', async () => {
    expect(await templateNarrator.say(AGREED)).toBe(
      'Agreed: the Two-storey family house from Maple Homes Ltd at 168,000 USD. ' +
        'Shall I prepare the agreement, or negotiate another house?'
    )
    expect(template({ kind: 'ask-criteria', missing: ['how many floors'] })).toBe('To start, tell me how many floors.')
    expect(template({ kind: 'verifying', results: 4, registrar: 'Real Estate Registry' })).toBe(
      'The registry returned 4 seller agents. Its scores are relevance, not trust, so I am verifying each ' +
        "entry's attestation myself, against the registrar I trust: Real Estate Registry."
    )
    expect(template({ kind: 'pick', houses: 1, sellers: 1 })).toBe(
      '1 house from 1 verified seller matches your criteria. Pick one, and I will negotiate its price.'
    )
    expect(
      template({
        kind: 'negotiating',
        seller: 'Maple Homes Ltd',
        title: 'Two-storey family house',
        askingPrice: 189_000,
        opening: 140_000,
        target: 150_000,
        limit: 175_000,
      })
    ).toContain('listed at 189,000 USD. I start at 140,000 USD, aim for 150,000 USD and will not go above 175,000 USD.')
  })
})

describe('keepsNumbers', () => {
  it('accepts the same numbers in another format, and nothing dropped or added', () => {
    expect(keepsNumbers('Agreed at 168,000 USD.', 'We settled on $168,000.')).toBe(true)
    expect(keepsNumbers('Agreed at 168,000 USD.', 'We settled on 168000 dollars.')).toBe(true)
    expect(keepsNumbers('Agreed at 168,000 USD.', 'We settled on 168K.')).toBe(false)
    expect(keepsNumbers('Agreed at 168,000 USD.', 'We settled on 168,000 USD, 2,000 under the asking price.')).toBe(
      false
    )
  })
})

describe('createNarrator with a model', () => {
  it('uses a rephrasing that keeps every number', async () => {
    const llm = model(
      'Deal! The Two-storey family house from Maple Homes Ltd is yours at $168,000. Prepare it, or try another?'
    )
    expect(await createNarrator(llm).say(AGREED)).toBe(
      'Deal! The Two-storey family house from Maple Homes Ltd is yours at $168,000. Prepare it, or try another?'
    )
    expect(llm.complete).toHaveBeenCalledWith(expect.objectContaining({ prompt: template(AGREED) }))
  })

  it('falls back to the template when the answer drops or changes a number', async () => {
    const log = vi.fn()
    expect(await createNarrator(model('Deal at a great price!'), { log }).say(AGREED)).toBe(template(AGREED))
    expect(await createNarrator(model('Deal at 165,000 USD.'), { log }).say(AGREED)).toBe(template(AGREED))
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('falls back to the template on an error or a timeout', async () => {
    const log = vi.fn()
    const failing = model(() => Promise.reject(new Error('rate limited')))
    expect(await createNarrator(failing, { log }).say(AGREED)).toBe(template(AGREED))

    const slow = model(() => new Promise<string>(() => undefined))
    expect(await createNarrator(slow, { log, timeoutMs: 10 }).say(AGREED)).toBe(template(AGREED))
    expect(log).toHaveBeenLastCalledWith('agreed: no answer within 10 ms; using the template')
  })
})

describe('readCriteriaWithLlm', () => {
  it('reads the JSON answer, fenced or not, keeping only the criteria members', async () => {
    const answer =
      '```json\n{"minFloors": 2, "minFloorArea": 75, "target": 150000, "limit": 175000, "garden": true}\n```'
    const read = await readCriteriaWithLlm(model(answer), 'the task')
    expect(read).toEqual({ minFloors: 2, minFloorArea: 75, target: 150_000, limit: 175_000 })
    expect(validCriteria(read)).toBe(true)
  })

  it('gives nothing usable for an answer without JSON, and nulls fail validation', async () => {
    expect(await readCriteriaWithLlm(model('I need more details.'), 'the task')).toBeUndefined()
    const partial = await readCriteriaWithLlm(model('{"minFloors": 2, "minFloorArea": null}'), 'the task')
    expect(validCriteria(partial)).toBe(false)
  })
})
