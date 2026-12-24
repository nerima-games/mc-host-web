import { describe, expect, it } from 'vitest'

import {
  createSessionHref,
  createUniqueSessionId,
  keepMultiplayerQuery,
  isServerSessionId,
  multiplayerHref,
  readSessionId,
  readSessionRoute,
  serverSessionId,
  sessionHref,
  sessionIdFromSearch,
} from '../apps/web/session-navigation'

describe('session navigation', () => {
  it('accepts supported session ids from the URL', () => {
    expect(readSessionId('?session=primary')).toBe('primary')
    expect(readSessionId('?session=e2e')).toBe('e2e')
    expect(readSessionId('?session=my-world-123e4567-e89b-12d3-a456-426614174000')).toBe(
      'my-world-123e4567-e89b-12d3-a456-426614174000',
    )
    expect(sessionIdFromSearch('?session=primary')).toBe('primary')
  })

  it('rejects missing and invalid session ids from the URL', () => {
    expect(sessionIdFromSearch('')).toBeUndefined()
    expect(sessionIdFromSearch('?session=')).toBeUndefined()
    expect(readSessionId('?session=World')).toBeUndefined()
    expect(readSessionId('?session=world%00id')).toBeUndefined()
    expect(readSessionId('?session=-world')).toBeUndefined()
    expect(readSessionId('?session=world_name')).toBeUndefined()
  })

  it('enforces the 128-character session id limit', () => {
    const id127 = `a${'-'.repeat(126)}`
    const id128 = `a${'-'.repeat(127)}`
    const id129 = `a${'-'.repeat(128)}`

    expect(readSessionId(`?session=${id127}`)).toBe(id127)
    expect(readSessionId(`?session=${id128}`)).toBe(id128)
    expect(readSessionId(`?session=${id129}`)).toBeUndefined()
  })

  it('encodes session ids when constructing a game URL', () => {
    expect(sessionHref('World / One')).toBe('./?session=World%20%2F%20One')
  })

  it('round-trips Unicode and reserved characters in creation metadata', () => {
    const href = createSessionHref('world-123', {
      name: '鉱山 & Plains / 100%?',
      mode: 'survival',
      difficulty: 'hard',
    })

    expect(readSessionRoute(new URL(href, 'https://example.test').search)).toEqual({
      kind: 'create',
      sessionId: 'world-123',
      metadata: { name: '鉱山 & Plains / 100%?', mode: 'survival', difficulty: 'hard' },
    })
    expect(readSessionRoute('?session=world-123')).toEqual({
      kind: 'load',
      sessionId: 'world-123',
    })
  })

  it('writes a creation URL that reads back with the same bonus chest choice', () => {
    const metadata = { name: 'World', mode: 'survival', difficulty: 'hard' } as const
    for (const bonusChest of [true, false]) {
      expect(readSessionRoute(createSessionHref('world-123', metadata, bonusChest).slice(2))).toStrictEqual({
        kind: 'create', sessionId: 'world-123', metadata, ...(bonusChest ? { bonusChest } : {}),
      })
    }
  })

  it('accepts only true for the bonus chest creation option', () => {
    const route = '?session=world-123&create=1&name=World&mode=survival'
    expect(readSessionRoute(`${route}&bonusChest=true`)).toMatchObject({ kind: 'create', bonusChest: true })
    for (const value of ['false', '1', '']) {
      expect(readSessionRoute(`${route}&bonusChest=${value}`)).toBeUndefined()
    }
  })

  it('writes a creation URL that reads back with the same seed', () => {
    const metadata = { name: 'World', mode: 'survival', difficulty: 'hard' } as const
    for (const seed of [0, -42, 20_260_728, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
      expect(readSessionRoute(createSessionHref('world-123', metadata, false, seed).slice(2))).toStrictEqual({
        kind: 'create', sessionId: 'world-123', metadata, seed,
      })
    }
  })

  it('rejects a seed that is not a safe integer or has no creation metadata', () => {
    const route = '?session=world-123&create=1&name=World&mode=survival'
    for (const value of ['', '-0', '1.5', '1e3', '007', 'abc', '9007199254740992']) {
      expect(readSessionRoute(`${route}&seed=${value}`)).toBeUndefined()
    }
    expect(readSessionRoute('?session=world-123&seed=1')).toBeUndefined()
  })

  it('keeps only the multiplayer query when a creation URL is rewritten', () => {
    const join = { url: 'wss://game.example/a?b=1&c=2', player: 'player-1', name: 'アレックス' }
    const created = multiplayerHref(createSessionHref('world-123', { name: 'World', mode: 'survival', difficulty: 'hard' }), join)
    const rewritten = keepMultiplayerQuery(sessionHref('world-123'), new URL(created, 'https://example.test').search)
    expect(rewritten).toBe(multiplayerHref(sessionHref('world-123'), join))
    expect(keepMultiplayerQuery(sessionHref('world-123'), '?session=world-123&loadError=x')).toBe(sessionHref('world-123'))
  })

  it('accepts Creative creation routes', () => {
    const href = createSessionHref('creative-world', {
      name: 'Creative World',
      mode: 'creative',
      difficulty: 'normal',
    })

    expect(readSessionRoute(new URL(href, 'https://example.test').search)).toEqual({
      kind: 'create',
      sessionId: 'creative-world',
      metadata: { name: 'Creative World', mode: 'creative', difficulty: 'normal' },
    })
  })

  it('reads each creation difficulty and defaults to normal', () => {
    const route = '?session=world-123&create=1&name=World&mode=survival'
    expect(readSessionRoute(route)).toMatchObject({ metadata: { difficulty: 'normal' } })
    for (const difficulty of ['peaceful', 'easy', 'normal', 'hard']) {
      expect(readSessionRoute(`${route}&difficulty=${difficulty}`)).toMatchObject({ metadata: { difficulty } })
    }
    for (const value of ['', 'Hard', 'extreme']) {
      expect(readSessionRoute(`${route}&difficulty=${value}`)).toBeUndefined()
    }
    expect(readSessionRoute('?session=world-123&difficulty=hard')).toBeUndefined()
  })

  it('rejects incomplete or invalid creation routes', () => {
    expect(readSessionRoute('?session=world-123&create=1&name=World')).toBeUndefined()
    expect(readSessionRoute('?session=world-123&create=1&name=&mode=survival')).toBeUndefined()
    expect(readSessionRoute('?session=world-123&create=1&name=World&mode=spectator')).toBeUndefined()
    expect(readSessionRoute('?session=world-123&name=World&mode=survival')).toBeUndefined()
  })

  it('normalizes and bounds creation world names', () => {
    expect(readSessionRoute('?session=world-123&create=1&name=%20World%20&mode=survival')).toEqual({
      kind: 'create',
      sessionId: 'world-123',
      metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
    })
    expect(readSessionRoute('?session=world-123&create=1&name=%20%20&mode=survival')).toBeUndefined()

    const name128 = 'w'.repeat(128)
    const name129 = 'w'.repeat(129)
    expect(readSessionRoute(`?session=world-123&create=1&name=${name128}&mode=survival`))
      .toMatchObject({ metadata: { name: name128 } })
    expect(readSessionRoute(`?session=world-123&create=1&name=${name129}&mode=survival`))
      .toBeUndefined()
  })

  it('gives each server one session id that no named world can have', () => {
    const hosts = ['localhost:8787', 'localhost-8787', 'play.example.com', 'play-example.com', '[::1]:8787']
    const ids = hosts.map(serverSessionId)
    expect(new Set(ids).size).toBe(hosts.length)
    for (const id of [...ids, serverSessionId('a.'.repeat(100))]) {
      expect(readSessionId(`?session=${id}`)).toBe(id)
      expect(isServerSessionId(id)).toBe(true)
    }
    expect(serverSessionId('Play.Example.com')).toBe(serverSessionId('play.example.com'))
    for (const name of ['mp', 'mp--', 'MP  x']) {
      expect(isServerSessionId(createUniqueSessionId(name, [], () => '123e4567-e89b-12d3-a456-426614174000'))).toBe(false)
    }
  })

  it('retries random ids that already exist', () => {
    const values = ['duplicate', 'unique'][Symbol.iterator]()
    expect(
      createUniqueSessionId(
        'My World',
        ['my-world-duplicate'],
        () => values.next().value ?? 'fallback',
      ),
    ).toBe('my-world-unique')
  })

  it('fails after all 32 random ids collide', () => {
    let attempts = 0
    expect(() =>
      createUniqueSessionId('My World', ['my-world-duplicate'], () => {
        attempts += 1
        return 'duplicate'
      }),
    ).toThrowError('Could not allocate a unique session id')
    expect(attempts).toBe(32)
  })
})
