import { test } from '@playwright/test'
import { startGameSession } from './helpers/session'

// The page's policy refuses a worker made from a string.
test.use({ bypassCSP: true })

test('G22IDB ways to write one batch while the game draws', async ({ page }) => {
  test.setTimeout(8 * 60_000)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  await page.waitForTimeout(12_000)
  const result = await page.evaluate(async () => {
    const lab = async () => {
      const RECORDS = 26
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('g22-scratch', 1)
        request.onupgradeneeded = () => { request.result.createObjectStore('records', { keyPath: 'key' }) }
        request.onsuccess = () => { resolve(request.result) }
        request.onerror = () => { reject(new Error(String(request.error))) }
      })
      const record = (name: string, index: number) => ({ key: `${name}/${String(index).padStart(3, '0')}`, value: 'x'.repeat(40_000) })
      const indexes = Array.from({ length: RECORDS }, (_, index) => index)
      const ways: Record<string, (store: IDBObjectStore, name: string) => void> = {
        'one at a time': (store, name) => {
          const next = (index: number): void => {
            if (index === RECORDS) return
            store.get(`${name}/${String(index).padStart(3, '0')}`).onsuccess = () => { store.put(record(name, index)).onsuccess = () => { next(index + 1) } }
          }
          next(0)
        },
        'all gets then all puts': (store, name) => {
          let waiting = RECORDS
          for (const index of indexes) store.get(`${name}/${String(index).padStart(3, '0')}`).onsuccess = () => {
            waiting -= 1
            if (waiting === 0) for (const at of indexes) store.put(record(name, at))
          }
        },
        'getAll then all puts': (store, name) => {
          store.getAll(IDBKeyRange.bound(`${name}/`, `${name}/~`)).onsuccess = () => { for (const at of indexes) store.put(record(name, at)) }
        },
        'getAll then puts and commit': (store, name) => {
          store.getAll(IDBKeyRange.bound(`${name}/`, `${name}/~`)).onsuccess = () => {
            for (const at of indexes) store.put(record(name, at))
            store.transaction.commit()
          }
        },
        'one get and one put of everything': (store, name) => {
          store.get(`${name}/all`).onsuccess = () => { store.put({ key: `${name}/all`, value: indexes.map((at) => record(name, at)) }) }
        },
      }
      const measured: Array<readonly [string, number]> = []
      for (let round = 0; round < 3; round += 1) {
        for (const [name, work] of Object.entries(ways)) {
          const start = performance.now()
          const transaction = database.transaction('records', 'readwrite')
          work(transaction.objectStore('records'), name)
          await new Promise<void>((resolve, reject) => {
            transaction.oncomplete = () => { resolve() }
            transaction.onabort = () => { reject(new Error(String(transaction.error))) }
          })
          measured.push([name, Math.round(performance.now() - start)])
        }
      }
      database.close()
      return measured
    }
    const inPage = await lab()
    const inWorker = await new Promise<unknown>((resolve) => {
      const source = `(${lab.toString()})().then((value) => postMessage(value), (error) => postMessage(String(error)))`
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
      const start = performance.now()
      worker.onmessage = ({ data }) => { resolve({ total: Math.round(performance.now() - start), measured: data as unknown }) }
      worker.onerror = (event) => { resolve(`worker error: ${event.message}`) }
    })
    return { quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality'), dpr: window.devicePixelRatio, inPage, inWorker }
  })
  console.log(`CAUSE ${test.info().project.name} idb ${JSON.stringify(result)}`)
})
