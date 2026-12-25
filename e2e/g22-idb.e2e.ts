import { test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('G22IDB one batch written record by record and written at once', async ({ page }) => {
  test.setTimeout(4 * 60_000)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  await page.waitForTimeout(12_000)
  const result = await page.evaluate(async () => {
    const RECORDS = 26
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('g22-scratch', 1)
      request.onupgradeneeded = () => { request.result.createObjectStore('records', { keyPath: 'key' }) }
      request.onsuccess = () => { resolve(request.result) }
      request.onerror = () => { reject(new Error(String(request.error))) }
    })
    const frames = () => Number(document.body.getAttribute('data-frames'))
    const record = (round: string, index: number) => ({ key: `${round}/${String(index)}`, value: 'x'.repeat(40_000) })
    const timed = async (round: string, work: (store: IDBObjectStore) => void) => {
      const [start, first] = [performance.now(), frames()]
      const transaction = database.transaction('records', 'readwrite')
      work(transaction.objectStore('records'))
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => { resolve() }
        transaction.onabort = () => { reject(new Error(String(transaction.error))) }
      })
      return [round, Math.round(performance.now() - start), frames() - first] as const
    }
    const chained = (round: string) => (store: IDBObjectStore): void => {
      const next = (index: number): void => {
        if (index === RECORDS) return
        store.get(`${round}/${String(index)}`).onsuccess = () => {
          store.put(record(round, index)).onsuccess = () => { next(index + 1) }
        }
      }
      next(0)
    }
    const together = (round: string) => (store: IDBObjectStore): void => {
      let waiting = RECORDS
      for (let index = 0; index < RECORDS; index += 1) {
        store.get(`${round}/${String(index)}`).onsuccess = () => {
          waiting -= 1
          if (waiting === 0) for (let at = 0; at < RECORDS; at += 1) store.put(record(round, at))
        }
      }
    }
    const measured = []
    for (let round = 0; round < 4; round += 1) {
      measured.push(await timed(`chained ${String(round)}`, chained(`c${String(round)}`)))
      measured.push(await timed(`together ${String(round)}`, together(`t${String(round)}`)))
    }
    database.close()
    return { quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality'), dpr: window.devicePixelRatio, measured }
  })
  console.log(`CAUSE ${test.info().project.name} idb ${JSON.stringify(result)}`)
})
