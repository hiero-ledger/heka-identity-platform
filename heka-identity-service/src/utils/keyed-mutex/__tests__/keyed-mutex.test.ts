import { KeyedMutex } from '..'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

const mutexCount = (locks: KeyedMutex) => (locks as unknown as { mutexes: Map<string, unknown> }).mutexes.size

describe('KeyedMutex', () => {
  test('runs the operations of one key one after another', async () => {
    const locks = new KeyedMutex()
    const events: string[] = []
    const gate = deferred()

    const first = locks.runExclusive('k', async () => {
      events.push('first start')
      await gate.promise
      events.push('first end')
    })
    const second = locks.runExclusive('k', () => {
      events.push('second start')
      return Promise.resolve()
    })
    await settle()
    expect(events).toEqual(['first start'])

    gate.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['first start', 'first end', 'second start'])
  })

  test('runs the operations of different keys at once', async () => {
    const locks = new KeyedMutex()
    const started: string[] = []
    const gate = deferred()
    const run = (key: string) =>
      locks.runExclusive(key, async () => {
        started.push(key)
        await gate.promise
      })

    const both = Promise.all([run('a'), run('b')])
    await settle()
    expect(started).toEqual(['a', 'b'])

    gate.resolve()
    await both
  })

  test('a failing operation passes its error on and releases the lock', async () => {
    const locks = new KeyedMutex()

    const failing = locks.runExclusive('k', () => Promise.reject(new Error('boom')))
    const next = locks.runExclusive('k', () => Promise.resolve('ran'))

    await expect(failing).rejects.toThrow('boom')
    await expect(next).resolves.toBe('ran')
    expect(mutexCount(locks)).toBe(0)
  })

  test("a waiting caller keeps the key's mutex, and none is left once all are done", async () => {
    const locks = new KeyedMutex()
    const events: string[] = []
    const firstGate = deferred()
    const secondGate = deferred()

    const first = locks.runExclusive('k', () => firstGate.promise)
    const second = locks.runExclusive('k', async () => {
      events.push('second start')
      await secondGate.promise
      events.push('second end')
    })
    firstGate.resolve()
    await first

    // the second caller holds the lock now, so a third one has to wait for the same mutex
    expect(mutexCount(locks)).toBe(1)
    const third = locks.runExclusive('k', () => {
      events.push('third start')
      return Promise.resolve()
    })
    await settle()
    expect(events).toEqual(['second start'])

    secondGate.resolve()
    await Promise.all([second, third])
    expect(events).toEqual(['second start', 'second end', 'third start'])
    expect(mutexCount(locks)).toBe(0)
  })
})
