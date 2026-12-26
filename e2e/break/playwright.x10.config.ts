import { join } from 'node:path'
import base from '../../playwright.catalog.config'
const { webServer: _webServer, ...rest } = base
export default { ...rest, testDir: join(process.cwd(), 'e2e/catalog/exec'), retries: 0, workers: 1 }
