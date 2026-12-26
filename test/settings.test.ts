import { AudioVolume } from '@nerima-games/mc-audio'
import { defineFormat, InMemoryStorageLayer, saveTo } from '@nerima-games/mc-save'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Result, Schema } from 'effect'

import {
  DEFAULT_PLAYER_SETTINGS,
  PLAYER_SETTINGS_FORMAT_NAME,
  PLAYER_SETTINGS_KEY,
  initialPlayerSettingsWrites,
  loadPlayerSettings,
  loadPlayerSettingsForSession,
  playerSettingsWriteFailed,
  playerSettingsWriteSucceeded,
  queuePlayerSettingsWrite,
  rebindPlayerSettings,
  resetPlayerBinding,
  savePlayerSettings,
  updatePlayerSettings,
  type PlayerSettingsV1,
} from '../apps/web/settings'

const DEFAULT_BINDINGS_LITERAL = {
  attack: 'MouseLeft',
  hotbarSlot1: 'Digit1',
  hotbarSlot2: 'Digit2',
  hotbarSlot3: 'Digit3',
  hotbarSlot4: 'Digit4',
  hotbarSlot5: 'Digit5',
  hotbarSlot6: 'Digit6',
  hotbarSlot7: 'Digit7',
  hotbarSlot8: 'Digit8',
  hotbarSlot9: 'Digit9',
  jump: 'Space',
  moveBackward: 'KeyS',
  moveForward: 'KeyW',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
  openChat: 'KeyT',
  openInventory: 'KeyE',
  pickBlock: 'MouseMiddle',
  sneak: 'ShiftLeft',
  sprint: 'ControlLeft',
  use: 'MouseRight',
}

const STORED_V2 = {
  sensitivity: 1.75,
  bindings: { ...DEFAULT_BINDINGS_LITERAL, moveForward: 'KeyS', moveBackward: 'KeyW' },
  masterVolume: 0.35,
  sfxVolume: 0,
  audioEnabled: false,
  captionsEnabled: true,
}
const DISPLAY_DEFAULTS = {
  language: 'ja', uiScale: 1, reducedMotion: 'system', colorVisionCorrection: 'off', showFps: false,
}
const GRAPHICS_DEFAULTS = { adaptiveQuality: true }
const CAMERA_DEFAULTS = { fovDegrees: 75 }
const VIEW_DEFAULTS = { viewBobbing: true }
const STORED_V3 = { ...STORED_V2, ...DISPLAY_DEFAULTS }
const STORED_V4 = { ...STORED_V3, ...GRAPHICS_DEFAULTS }
const STORED_V5 = { ...STORED_V4, ...CAMERA_DEFAULTS }
const MIGRATED_V2 = { ...STORED_V5, ...VIEW_DEFAULTS }

// Writes a payload under the player settings format name and the given
// version without the strict schema, the way an older or corrupted build could.
const storeRaw = (version: number, payload: unknown) =>
  saveTo(
    Result.getOrThrow(defineFormat({ name: PLAYER_SETTINGS_FORMAT_NAME, version, schema: Schema.Unknown })),
    PLAYER_SETTINGS_KEY,
    payload,
  )

const loadFailureTag = Effect.gen(function* () {
  const error = yield* Effect.flip(loadPlayerSettings())
  return error._tag
})

const volume = (value: number): AudioVolume => Result.getOrThrow(AudioVolume.result(value))

const settingsWith = (patch: Partial<PlayerSettingsV1>): PlayerSettingsV1 => ({ ...DEFAULT_PLAYER_SETTINGS, ...patch })

describe('player settings v2 storage', () => {
  it.effect('migrates v2 without changing existing values', () =>
    Effect.gen(function* () {
      yield* storeRaw(2, STORED_V2)
      expect(yield* loadPlayerSettings()).toEqual(MIGRATED_V2)
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('migrates v3 without choosing a graphics preset for the player', () =>
    Effect.gen(function* () {
      yield* storeRaw(3, { ...STORED_V3, showFps: true })
      expect(yield* loadPlayerSettings()).toEqual({ ...MIGRATED_V2, showFps: true })
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('round-trips the graphics settings and rejects an unknown preset', () =>
    Effect.gen(function* () {
      yield* savePlayerSettings(settingsWith({ graphicsQuality: 'ultra', adaptiveQuality: false }))
      expect(yield* loadPlayerSettings()).toMatchObject({ graphicsQuality: 'ultra', adaptiveQuality: false })
      yield* storeRaw(4, { ...STORED_V4, graphicsQuality: 'extreme' })
      expect(yield* loadFailureTag).toBe('SaveDecodeError')
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('migrates v4 with the field of view it was played at', () =>
    Effect.gen(function* () {
      yield* storeRaw(4, { ...STORED_V4, graphicsQuality: 'low', renderDistance: 8 })
      expect(yield* loadPlayerSettings()).toEqual({ ...STORED_V4, graphicsQuality: 'low', renderDistance: 8, fovDegrees: 75, viewBobbing: true })
      yield* storeRaw(4, { ...STORED_V4, fovDegrees: 90 })
      expect(yield* loadFailureTag).toBe('SaveDecodeError')
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('round-trips a field of view from 30 to 110 and rejects any other', () =>
    Effect.gen(function* () {
      for (const fovDegrees of [30, 90, 110]) {
        yield* savePlayerSettings(settingsWith({ fovDegrees }))
        expect((yield* loadPlayerSettings()).fovDegrees).toBe(fovDegrees)
      }
      expect(Result.isFailure(updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, { fovDegrees: Number.NaN }))).toBe(true)
      for (const fovDegrees of [29, 111]) {
        expect(Result.isFailure(updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, { fovDegrees }))).toBe(true)
        yield* storeRaw(6, { ...MIGRATED_V2, fovDegrees })
        expect(yield* loadFailureTag).toBe('SaveDecodeError')
      }
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('migrates v5 with view bobbing on and keeps the choice to turn it off', () =>
    Effect.gen(function* () {
      yield* storeRaw(5, { ...STORED_V5, fovDegrees: 90 })
      expect(yield* loadPlayerSettings()).toEqual({ ...MIGRATED_V2, fovDegrees: 90 })
      yield* savePlayerSettings(settingsWith({ viewBobbing: false }))
      expect((yield* loadPlayerSettings()).viewBobbing).toBe(false)
      yield* storeRaw(5, { ...STORED_V5, viewBobbing: false })
      expect(yield* loadFailureTag).toBe('SaveDecodeError')
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('rejects a corrupted v3 setting', () =>
    Effect.gen(function* () {
      yield* storeRaw(3, { ...STORED_V3, uiScale: 99 })
      expect(yield* loadFailureTag).toBe('SaveDecodeError')
    }).pipe(Effect.provide(InMemoryStorageLayer)))
  for (const [name, patch] of [
    ['ui scale', { uiScale: 0.8 }],
    ['language', { language: 'fr' }],
    ['color vision', { colorVisionCorrection: 'invalid' }],
  ] as const) {
    it.effect(`rejects an invalid v3 ${name}`, () =>
      Effect.gen(function* () {
        yield* storeRaw(3, { ...STORED_V3, ...patch })
        expect(yield* loadFailureTag).toBe('SaveDecodeError')
      }).pipe(Effect.provide(InMemoryStorageLayer)))
  }
  it.effect('loads defaults when nothing is stored', () =>
    Effect.gen(function* () {
      expect(yield* loadPlayerSettings()).toEqual({
        sensitivity: 1,
        bindings: DEFAULT_BINDINGS_LITERAL,
        masterVolume: 0.8,
        sfxVolume: 1,
        audioEnabled: true,
        captionsEnabled: true,
        ...DISPLAY_DEFAULTS,
        ...GRAPHICS_DEFAULTS,
        ...CAMERA_DEFAULTS,
        ...VIEW_DEFAULTS,
      })
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('round-trips a valid value', () =>
    Effect.gen(function* () {
      yield* savePlayerSettings(settingsWith({
        sensitivity: 1.75,
        bindings: { ...DEFAULT_BINDINGS_LITERAL, moveForward: 'KeyS', moveBackward: 'KeyW' },
        masterVolume: volume(0.35),
        sfxVolume: volume(0),
        audioEnabled: false,
      }))

      expect(yield* loadPlayerSettings()).toEqual(MIGRATED_V2)
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('round-trips render distance and rejects out-of-range values', () =>
    Effect.gen(function* () {
      yield* savePlayerSettings(settingsWith({ renderDistance: 8 }))
      expect((yield* loadPlayerSettings()).renderDistance).toBe(8)
      for (const renderDistance of [1, 17, 2.5]) {
        expect(Result.isFailure(updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, { renderDistance }))).toBe(true)
      }
      expect(Result.isSuccess(updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, { renderDistance: 2 }))).toBe(true)
      expect(Result.isSuccess(updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, { renderDistance: 16 }))).toBe(true)
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  const invalidStored: ReadonlyArray<readonly [string, unknown]> = [
    ['render distance below range', { ...STORED_V2, renderDistance: 1 }],
    ['render distance above range', { ...STORED_V2, renderDistance: 17 }],
    ['render distance fractional', { ...STORED_V2, renderDistance: 5.5 }],
    ['sensitivity above range', { ...STORED_V2, sensitivity: 99 }],
    ['master volume below range', { ...STORED_V2, masterVolume: -2 }],
    ['sensitivity of the wrong type', { ...STORED_V2, sensitivity: '1.5' }],
    ['audioEnabled of the wrong type', { ...STORED_V2, audioEnabled: 'yes' }],
    ['an unknown key', { ...STORED_V2, fov: 70 }],
    ['a missing field', { sensitivity: 1, bindings: DEFAULT_BINDINGS_LITERAL, masterVolume: 0.8, sfxVolume: 1, audioEnabled: true }],
    ['duplicate binding codes', { ...STORED_V2, bindings: { ...DEFAULT_BINDINGS_LITERAL, jump: 'KeyW' } }],
    ['a reserved binding code', { ...STORED_V2, bindings: { ...DEFAULT_BINDINGS_LITERAL, jump: 'Tab' } }],
    ['a blank binding code', { ...STORED_V2, bindings: { ...DEFAULT_BINDINGS_LITERAL, jump: '  ' } }],
    ['a stored escape binding', { ...STORED_V2, bindings: { ...DEFAULT_BINDINGS_LITERAL, escape: 'KeyQ' } }],
    ['a missing binding action', { ...STORED_V2, bindings: { moveForward: 'KeyW' } }],
    ['a non-record payload', 'corrupt'],
  ]
  for (const [name, payload] of invalidStored) {
    it.effect(`fails with SaveDecodeError for ${name}`, () =>
      Effect.gen(function* () {
        yield* storeRaw(2, payload)
        expect(yield* loadFailureTag).toBe('SaveDecodeError')
      }).pipe(Effect.provide(InMemoryStorageLayer)))
  }

  const boundaries: ReadonlyArray<readonly [string, Readonly<Record<string, number>>, boolean]> = [
    ['sensitivity 0.1', { sensitivity: 0.1 }, true],
    ['sensitivity 3', { sensitivity: 3 }, true],
    ['sensitivity 0.099', { sensitivity: 0.099 }, false],
    ['sensitivity 3.01', { sensitivity: 3.01 }, false],
    ['master volume 0', { masterVolume: 0 }, true],
    ['master volume 1', { masterVolume: 1 }, true],
    ['master volume -0.01', { masterVolume: -0.01 }, false],
    ['master volume 1.01', { masterVolume: 1.01 }, false],
    ['sfx volume 0', { sfxVolume: 0 }, true],
    ['sfx volume 1', { sfxVolume: 1 }, true],
    ['sfx volume -0.01', { sfxVolume: -0.01 }, false],
    ['sfx volume 1.01', { sfxVolume: 1.01 }, false],
  ]
  for (const [name, patch, accepted] of boundaries) {
    it.effect(`${accepted ? 'accepts' : 'rejects'} stored ${name}`, () =>
      Effect.gen(function* () {
        yield* storeRaw(2, { ...STORED_V2, ...patch })
        const loaded = yield* Effect.result(loadPlayerSettings())
        if (accepted) {
          expect(loaded).toEqual(Result.succeed({ ...MIGRATED_V2, ...patch }))
        } else {
          expect(Result.isFailure(loaded) && loaded.failure._tag).toBe('SaveDecodeError')
        }
      }).pipe(Effect.provide(InMemoryStorageLayer)))
  }

  it.effect('refuses to save an invalid value and leaves storage unchanged', () =>
    Effect.gen(function* () {
      yield* storeRaw(2, STORED_V2)

      const error = yield* Effect.flip(savePlayerSettings(settingsWith({ sensitivity: 99 })))
      const duplicate = yield* Effect.flip(savePlayerSettings(settingsWith({
        bindings: { ...DEFAULT_BINDINGS_LITERAL, jump: 'KeyW' },
      })))

      expect(error._tag).toBe('SaveDecodeError')
      expect(duplicate._tag).toBe('SaveDecodeError')
      expect(yield* loadPlayerSettings()).toEqual(MIGRATED_V2)
    }).pipe(Effect.provide(InMemoryStorageLayer)))
})

describe('loadPlayerSettingsForSession', () => {
  it.effect('starts with the stored settings and no failure', () =>
    Effect.gen(function* () {
      yield* storeRaw(2, STORED_V2)
      expect(yield* loadPlayerSettingsForSession()).toEqual({ settings: MIGRATED_V2, failure: undefined })
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('starts with the defaults and keeps the failure for an unreadable record, which it leaves stored', () =>
    Effect.gen(function* () {
      yield* storeRaw(2, { ...STORED_V2, sensitivity: 99 })
      const loaded = yield* loadPlayerSettingsForSession()
      expect(loaded.settings).toBe(DEFAULT_PLAYER_SETTINGS)
      expect(loaded.failure?._tag).toBe('SaveDecodeError')
      expect(yield* loadFailureTag).toBe('SaveDecodeError')
    }).pipe(Effect.provide(InMemoryStorageLayer)))
})

describe('player settings write settlement', () => {
  const initial = settingsWith({ sensitivity: 1 })
  const first = settingsWith({ sensitivity: 1.5 })
  const second = settingsWith({ sensitivity: 2 })

  it('records a successful latest write as saved', () => {
    const queued = queuePlayerSettingsWrite(initialPlayerSettingsWrites(initial), first)
    expect(queued).toEqual({ applied: first, saved: initial })
    expect(playerSettingsWriteSucceeded(queued, first)).toEqual({
      writes: { applied: first, saved: first },
      latest: true,
    })
  })

  it('restores the saved value after the latest write fails', () => {
    const saved = playerSettingsWriteSucceeded(
      queuePlayerSettingsWrite(initialPlayerSettingsWrites(initial), first),
      first,
    ).writes
    const queued = queuePlayerSettingsWrite(saved, second)
    expect(playerSettingsWriteFailed(queued, second)).toEqual({
      writes: { applied: first, saved: first },
      latest: true,
    })
  })

  it('restores the starting value when no write has succeeded yet', () => {
    const queued = queuePlayerSettingsWrite(initialPlayerSettingsWrites(initial), first)
    expect(playerSettingsWriteFailed(queued, first).writes).toEqual({ applied: initial, saved: initial })
  })

  it('keeps a newer queued value when an older write fails, and saves it when it succeeds', () => {
    const queued = queuePlayerSettingsWrite(
      queuePlayerSettingsWrite(initialPlayerSettingsWrites(initial), first),
      second,
    )
    const olderFailed = playerSettingsWriteFailed(queued, first)
    expect(olderFailed).toEqual({ writes: queued, latest: false })
    expect(playerSettingsWriteSucceeded(olderFailed.writes, second)).toEqual({
      writes: { applied: second, saved: second },
      latest: true,
    })
  })

  it('records an older success as saved without reporting it as the latest', () => {
    const queued = queuePlayerSettingsWrite(
      queuePlayerSettingsWrite(initialPlayerSettingsWrites(initial), first),
      second,
    )
    const olderSaved = playerSettingsWriteSucceeded(queued, first)
    expect(olderSaved).toEqual({ writes: { applied: second, saved: first }, latest: false })
    expect(playerSettingsWriteFailed(olderSaved.writes, second).writes).toEqual({ applied: first, saved: first })
  })
})

it('restores the saved render distance after the latest write fails', () => {
  const saved = settingsWith({ renderDistance: 5 })
  const next = settingsWith({ renderDistance: 8 })
  const queued = queuePlayerSettingsWrite(initialPlayerSettingsWrites(saved), next)
  expect(playerSettingsWriteFailed(queued, next).writes.applied.renderDistance).toBe(5)
})

describe('player settings v1 migration', () => {
  it.effect('loads a full v1 record unchanged', () =>
    Effect.gen(function* () {
      yield* storeRaw(1, STORED_V2)
      expect(yield* loadPlayerSettings()).toEqual(MIGRATED_V2)
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('fills only the omitted fields and binding actions', () =>
    Effect.gen(function* () {
      const { moveLeft: _moveLeft, hotbarSlot9: _hotbarSlot9, ...partialBindings } = {
        ...DEFAULT_BINDINGS_LITERAL,
        jump: 'KeyJ',
      }
      yield* storeRaw(1, {
        sensitivity: 2,
        bindings: partialBindings,
        masterVolume: 0.5,
        sfxVolume: 0.25,
        audioEnabled: false,
      })

      expect(yield* loadPlayerSettings()).toEqual({
        sensitivity: 2,
        bindings: { ...DEFAULT_BINDINGS_LITERAL, jump: 'KeyJ' },
        masterVolume: 0.5,
        sfxVolume: 0.25,
        audioEnabled: false,
        captionsEnabled: true,
        ...DISPLAY_DEFAULTS,
        ...GRAPHICS_DEFAULTS,
        ...CAMERA_DEFAULTS,
        ...VIEW_DEFAULTS,
      })
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  it.effect('fills every field of an empty v1 record', () =>
    Effect.gen(function* () {
      yield* storeRaw(1, {})
      expect(yield* loadPlayerSettings()).toEqual({
        sensitivity: 1,
        bindings: DEFAULT_BINDINGS_LITERAL,
        masterVolume: 0.8,
        sfxVolume: 1,
        audioEnabled: true,
        captionsEnabled: true,
        ...DISPLAY_DEFAULTS,
        ...GRAPHICS_DEFAULTS,
        ...CAMERA_DEFAULTS,
        ...VIEW_DEFAULTS,
      })
    }).pipe(Effect.provide(InMemoryStorageLayer)))

  const invalidV1: ReadonlyArray<readonly [string, unknown]> = [
    ['an out-of-range present value', { sensitivity: 99 }],
    ['a present value of the wrong type', { captionsEnabled: 'no' }],
    ['present bindings that are not a record', { bindings: 'KeyW' }],
    ['a present invalid binding code', { bindings: { moveForward: 'Escape' } }],
    ['a non-record payload', ['corrupt']],
  ]
  for (const [name, payload] of invalidV1) {
    it.effect(`fails with SaveDecodeError for ${name}`, () =>
      Effect.gen(function* () {
        yield* storeRaw(1, payload)
        expect(yield* loadFailureTag).toBe('SaveDecodeError')
      }).pipe(Effect.provide(InMemoryStorageLayer)))
  }
})

describe('rebindPlayerSettings', () => {
  it('swaps a duplicate binding', () => {
    expect(rebindPlayerSettings(DEFAULT_BINDINGS_LITERAL, 'moveForward', 'KeyS')).toEqual(Result.succeed({
      ...DEFAULT_BINDINGS_LITERAL,
      moveForward: 'KeyS',
      moveBackward: 'KeyW',
    }))
  })

  it('binds an unused code without touching other actions', () => {
    expect(rebindPlayerSettings(DEFAULT_BINDINGS_LITERAL, 'jump', 'KeyJ')).toEqual(Result.succeed({
      ...DEFAULT_BINDINGS_LITERAL,
      jump: 'KeyJ',
    }))
  })

  const rejections: ReadonlyArray<readonly [string, 'blank-key' | 'reserved-key']> = [
    ['', 'blank-key'],
    ['   ', 'blank-key'],
    ['Escape', 'reserved-key'],
    ['Tab', 'reserved-key'],
  ]
  for (const [code, reason] of rejections) {
    it(`rejects ${JSON.stringify(code)} as ${reason}`, () => {
      expect(rebindPlayerSettings(DEFAULT_BINDINGS_LITERAL, 'jump', code)).toEqual(Result.fail({
        _tag: 'PlayerBindingRejected',
        action: 'jump',
        code,
        reason,
      }))
    })
  }
})

describe('resetPlayerBinding', () => {
  it('restores one action and leaves the other changes alone', () => {
    const changed = { ...DEFAULT_BINDINGS_LITERAL, jump: 'KeyJ', sprint: 'KeyR' }
    expect(resetPlayerBinding(changed, 'jump')).toEqual(Result.succeed({ ...DEFAULT_BINDINGS_LITERAL, sprint: 'KeyR' }))
  })

  it('hands the given-up key to the action that held the default', () => {
    const changed = { ...DEFAULT_BINDINGS_LITERAL, jump: 'KeyW', moveForward: 'KeyJ', moveBackward: 'Space', sprint: 'KeyS' }
    const reset = Result.getOrThrow(resetPlayerBinding(changed, 'jump'))
    expect(reset).toEqual({ ...changed, jump: 'Space', moveBackward: 'KeyW' })
    expect(new Set(Object.values(reset)).size).toBe(Object.values(reset).length)
  })

  it('changes nothing for an action already at its default', () => {
    expect(resetPlayerBinding(DEFAULT_BINDINGS_LITERAL, 'jump')).toEqual(Result.succeed(DEFAULT_BINDINGS_LITERAL))
  })
})

describe('updatePlayerSettings', () => {
  it('applies a valid patch', () => {
    expect(updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, {
      sensitivity: 0.1,
      masterVolume: volume(0),
      captionsEnabled: false,
    })).toEqual(Result.succeed({
      sensitivity: 0.1,
      bindings: DEFAULT_BINDINGS_LITERAL,
      masterVolume: 0,
      sfxVolume: 1,
      audioEnabled: true,
      captionsEnabled: false,
      ...DISPLAY_DEFAULTS,
      ...GRAPHICS_DEFAULTS,
      ...CAMERA_DEFAULTS,
      ...VIEW_DEFAULTS,
    }))
  })

  it('fails for a value mc-sim rejects', () => {
    const updated = updatePlayerSettings(DEFAULT_PLAYER_SETTINGS, { sensitivity: 3.01 })
    expect(Result.isFailure(updated) && updated.failure._tag).toBe('SchemaError')
  })

  it('fails when the current bindings are invalid', () => {
    const updated = updatePlayerSettings(
      settingsWith({ bindings: { ...DEFAULT_BINDINGS_LITERAL, jump: 'KeyW' } }),
      { audioEnabled: false },
    )
    expect(Result.isFailure(updated) && updated.failure._tag).toBe('SchemaError')
  })
})
