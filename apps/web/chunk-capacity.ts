import { MAX_RENDER_DISTANCE } from '@nerima-games/mc-kernel'
import { ChunkCapacity } from '@nerima-games/mc-worldgen'

export const MAX_STREAM_CHUNK_CAPACITY: ChunkCapacity = ChunkCapacity(2 * (2 * MAX_RENDER_DISTANCE + 1) ** 2)
