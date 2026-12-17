import { Mutex } from 'async-mutex'

/**
 * A lock per key within this process, so operations on unrelated keys don't wait in one queue. Not re-entrant: an
 * operation that takes the lock of its own key again waits forever.
 */
export class KeyedMutex {
  private readonly mutexes = new Map<string, Mutex>()

  public async runExclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
    let mutex = this.mutexes.get(key)
    if (!mutex) {
      mutex = new Mutex()
      this.mutexes.set(key, mutex)
    }
    try {
      return await mutex.runExclusive(operation)
    } finally {
      // A release hands the mutex to the next waiter at once, so it stays locked while anyone waits for the key
      if (!mutex.isLocked()) {
        this.mutexes.delete(key)
      }
    }
  }
}
