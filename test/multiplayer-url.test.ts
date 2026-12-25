import { describe, expect, it } from 'vitest'

import { multiplayerServerUrl, validateMultiplayerUrl } from '../apps/web/multiplayer-url'

describe('multiplayer WebSocket URL validation', () => {
  it('allows wss from HTTPS and non-HTTPS pages', () => {
    expect(validateMultiplayerUrl('wss://game.example/socket', 'https://game.example').ok).toBe(true)
    expect(validateMultiplayerUrl('wss://game.example/socket', 'http://game.example').ok).toBe(true)
  })

  it('requires wss on HTTPS pages, including loopback pages', () => {
    expect(validateMultiplayerUrl('ws://localhost:8787', 'https://localhost')).toEqual({
      ok: false,
      message: 'HTTPS pages require a secure wss:// multiplayer server.',
    })
  })

  it.each([
    ['http://localhost:5173', 'ws://localhost:8787'],
    ['http://127.0.0.1:5173', 'ws://127.0.0.1:8787'],
    ['http://[::1]:5173', 'ws://[::1]:8787'],
    ['http://localhost:5173', 'ws://127.0.0.1:8787'],
  ])('allows ws when page %s and server %s are both loopback', (pageUrl, serverUrl) => {
    expect(validateMultiplayerUrl(serverUrl, pageUrl).ok).toBe(true)
  })

  it.each([
    ['http://game.example', 'ws://localhost:8787'],
    ['http://localhost:5173', 'ws://game.example'],
    ['http://localhost.example:5173', 'ws://localhost:8787'],
    ['http://localhost:5173', 'ws://127.0.0.2:8787'],
  ])('rejects ws unless both page %s and server %s are exact loopback addresses', (pageUrl, serverUrl) => {
    expect(validateMultiplayerUrl(serverUrl, pageUrl)).toEqual({
      ok: false,
      message: 'ws:// is only allowed when both this page and the multiplayer server use a loopback address.',
    })
  })

  it('rejects invalid and non-WebSocket URLs with user-facing errors', () => {
    expect(validateMultiplayerUrl('not a URL', 'http://localhost')).toEqual({
      ok: false,
      message: 'Enter a valid multiplayer server URL.',
    })
    expect(validateMultiplayerUrl('https://game.example', 'https://game.example')).toEqual({
      ok: false,
      message: 'Multiplayer server must use ws:// or wss://.',
    })
  })
})

describe('multiplayer server addresses', () => {
  it.each([
    ['play.example:8787', 'https://game.example', 'wss://play.example:8787/ws'],
    ['localhost:8787', 'https://game.example', 'wss://localhost:8787/ws'],
    ['localhost:8787', 'http://127.0.0.1:5173', 'ws://localhost:8787/ws'],
    [' play.example ', 'http://localhost:5173', 'wss://play.example/ws'],
  ])('reads %s typed on %s as %s', (address, page, expected) => {
    const result = multiplayerServerUrl(address, page)
    expect(result.ok && result.url.href).toBe(expected)
  })

  it('rejects an address that names no server', () => {
    expect(multiplayerServerUrl('', 'https://game.example').ok).toBe(false)
    expect(multiplayerServerUrl('two words', 'https://game.example').ok).toBe(false)
  })
})
