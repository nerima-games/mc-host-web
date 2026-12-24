import {
  normalizeWorldName,
  SESSION_DIFFICULTIES,
  type SessionMetadata,
} from './session-persistence'

const SESSION_ID_ATTEMPTS = 32
const MAX_SESSION_ID_LENGTH = 128
const SESSION_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u

export type SessionRoute =
  | { readonly kind: 'load'; readonly sessionId: string }
  | { readonly kind: 'create'; readonly sessionId: string; readonly metadata: SessionMetadata; readonly bonusChest?: boolean; readonly seed?: number }

const SEED_PATTERN = /^(?:0|-?[1-9]\d*)$/u
const MULTIPLAYER_PARAMETERS = ['multiplayer', 'player', 'multiplayerName'] as const

const readSeed = (value: string): number | undefined => {
  const seed = SEED_PATTERN.test(value) ? Number(value) : undefined
  return Number.isSafeInteger(seed) ? seed : undefined
}

const sessionNameSlug = (name: string): string => {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, 40)
  return slug.length > 0 ? slug : 'world'
}

export const readSessionId = (search: string): string | undefined => {
  const value = new URLSearchParams(search).get('session')
  if (
    value === null ||
    value.length === 0 ||
    value.length > MAX_SESSION_ID_LENGTH ||
    !SESSION_ID_PATTERN.test(value)
  ) {
    return undefined
  }
  return value
}

export const sessionIdFromSearch: typeof readSessionId = readSessionId

export const readSessionRoute = (search: string): SessionRoute | undefined => {
  const parameters = new URLSearchParams(search)
  const sessionId = readSessionId(search)
  if (sessionId === undefined) return undefined

  const create = parameters.get('create')
  const name = parameters.get('name')
  const mode = parameters.get('mode')
  const bonusChest = parameters.get('bonusChest')
  const requestedSeed = parameters.get('seed')
  const seed = requestedSeed === null ? undefined : readSeed(requestedSeed)
  const requestedDifficulty = parameters.get('difficulty')
  const difficulty = SESSION_DIFFICULTIES.find((candidate) => candidate === (requestedDifficulty ?? 'normal'))
  const normalizedName = name === null ? undefined : normalizeWorldName(name)
  const hasCreationParameter = create !== null || name !== null || mode !== null || bonusChest !== null
    || requestedDifficulty !== null || requestedSeed !== null
  if (!hasCreationParameter) return { kind: 'load', sessionId }
  if (
    create !== '1'
    || normalizedName === undefined
    || (mode !== 'survival' && mode !== 'creative')
    || (bonusChest !== null && bonusChest !== 'true')
    || difficulty === undefined
    || (requestedSeed !== null && seed === undefined)
  ) {
    return undefined
  }

  return {
    kind: 'create',
    sessionId,
    metadata: { name: normalizedName, mode, difficulty },
    ...(bonusChest === 'true' ? { bonusChest: true } : {}),
    ...(seed === undefined ? {} : { seed }),
  }
}

export const sessionHref = (sessionId: string): string =>
  `./?session=${encodeURIComponent(sessionId)}`

export const createSessionHref = (sessionId: string, metadata: SessionMetadata, bonusChest = false, seed?: number): string => {
  const parameters = new URLSearchParams({
    session: sessionId,
    create: '1',
    name: metadata.name,
    mode: metadata.mode,
    difficulty: metadata.difficulty,
    ...(bonusChest ? { bonusChest: 'true' } : {}),
    ...(seed === undefined ? {} : { seed: String(seed) }),
  })
  return `./?${parameters.toString()}`
}

export type MultiplayerJoin = { readonly url: string; readonly player: string; readonly name: string }

export const multiplayerHref = (href: string, join: MultiplayerJoin): string =>
  `${href}&${new URLSearchParams({ multiplayer: join.url, player: join.player, multiplayerName: join.name }).toString()}`

export const keepMultiplayerQuery = (href: string, search: string): string => {
  const current = new URLSearchParams(search)
  const kept = new URLSearchParams(MULTIPLAYER_PARAMETERS.flatMap((name) => {
    const value = current.get(name)
    return value === null ? [] : [[name, value]]
  }))
  return kept.size === 0 ? href : `${href}&${kept.toString()}`
}

const SERVER_SESSION_PREFIX = 'mp--'

/** One server keeps one session; a named world never gets two hyphens after its slug. */
export const serverSessionId = (host: string): string => {
  const encoded = host.toLowerCase().replace(/[^a-z0-9]/gu, (character) => `-${(character.codePointAt(0) ?? 0).toString(16)}-`)
  return `${SERVER_SESSION_PREFIX}${encoded}`.slice(0, MAX_SESSION_ID_LENGTH)
}

export const isServerSessionId = (sessionId: string): boolean => sessionId.startsWith(SERVER_SESSION_PREFIX)

export const createUniqueSessionId = (
  worldName: string,
  existingIds: Iterable<string>,
  randomId: () => string = () => crypto.randomUUID(),
): string => {
  const existing = new Set(existingIds)
  const prefix = sessionNameSlug(worldName)
  for (let attempt = 0; attempt < SESSION_ID_ATTEMPTS; attempt += 1) {
    const candidate = `${prefix}-${randomId()}`
    if (!existing.has(candidate)) return candidate
  }
  throw new Error('Could not allocate a unique session id')
}
