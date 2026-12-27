import { shelter } from '../exec/shelter'
import type { Stage } from './section'

export const netherPortal: Stage = { id: 'J10', title: 'ネザーへの門', fixture: 'J10', end: 'enter-nether', before: shelter }
