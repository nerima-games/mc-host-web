import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const mainSource = readFileSync(new URL('../apps/web/main.ts', import.meta.url), 'utf8')
const gameEventsSource = readFileSync(new URL('../apps/web/entrypoints/host-game-events.ts', import.meta.url), 'utf8')
const frameInputSource = readFileSync(new URL('../apps/web/tick/frame-input.ts', import.meta.url), 'utf8')
const hostFrameSource = readFileSync(new URL('../apps/web/entrypoints/host-frame.ts', import.meta.url), 'utf8')
const postFrameGameplayPath = new URL('../apps/web/tick/post-frame-gameplay.ts', import.meta.url)
const postFrameGameplaySource = existsSync(postFrameGameplayPath)
  ? readFileSync(postFrameGameplayPath, 'utf8')
  : mainSource

const positionOf = (source: string, marker: string, fromIndex = 0): number => {
  const position = source.indexOf(marker, fromIndex)
  expect(position, `expected source to contain ${marker}`).toBeGreaterThanOrEqual(0)
  return position
}

describe('H4b main.ts wiring', () => {
  it('finalizes the portal destination through the player view after its world batch', () => {
    const start = positionOf(gameEventsSource, 'const applyPortalTravels = () =>')
    const end = positionOf(gameEventsSource, '  return {\n    syncPortalCandidatesFor,', start)
    const portalSource = gameEventsSource.slice(start, end)
    expect(portalSource).toContain('drainPortalTravels(gameplayState)')
    expect(portalSource).toContain('for (const travel of travels)')
    expect(positionOf(portalSource, 'yield* commitPlannedEdits(toDimension, edits)'))
      .toBeLessThan(positionOf(portalSource, 'yield* playerApi.restore({'))
    expect(portalSource).toContain('PositionAxis(destinationCell.x + 0.5)')
    expect(portalSource).toContain('PositionAxis(landing === undefined ? destination.y : landing.floorY + 1)')
    expect(portalSource).toContain('PositionAxis(destinationCell.z + 0.5)')
    expect(portalSource).toContain('}, toDimension)')
  })

  it('decides whether a lost pointer lock may pause without the world commit permit', () => {
    expect(mainSource).toContain('canPause: () => Effect.runSync(world.syncedVitals).healthPoints > 0,')
    expect(mainSource).toContain('getSyncedPlayerHealthPoints: () => Effect.runSync(world.syncedVitals).healthPoints,')
  })

  it('connects the main-owned inventory state and commands before installing listeners and starting tick', () => {
    const clientContextStart = positionOf(mainSource, 'const multiplayerClientContext: MultiplayerClientContext = {')
    const clientCreation = positionOf(mainSource, 'const multiplayerClientApi = createMultiplayerClient(multiplayerClientContext)')
    const clientDestructure = positionOf(mainSource, '} = multiplayerClientApi', clientCreation)
    const runtimeCreation = positionOf(mainSource, 'const inventoryRuntime = createPlayerUiRuntime({')
    const runtimeDestructure = positionOf(mainSource, '} = inventoryRuntime')
    const listenerInstallation = positionOf(mainSource, 'installInventoryListeners()')
    const pauseInstallation = positionOf(mainSource, 'const pauseMenu = installPlayerPauseMenu({')
    const tickStart = positionOf(mainSource, 'const tick = (() => {')

    expect(clientCreation).toBeLessThan(runtimeCreation)
    expect(clientContextStart).toBeLessThan(clientCreation)
    expect(clientCreation).toBeLessThan(clientDestructure)
    expect(clientDestructure).toBeLessThan(runtimeCreation)
    expect(runtimeCreation).toBeLessThan(runtimeDestructure)
    expect(runtimeDestructure).toBeLessThan(listenerInstallation)
    expect(listenerInstallation).toBeLessThan(pauseInstallation)
    expect(pauseInstallation).toBeLessThan(tickStart)

    const multiplayerClientContext = mainSource.slice(clientContextStart, clientCreation)
    for (const [field, variable] of [
      ['inventoryMode', 'inventoryMode'],
      ['activeFurnaceKey', 'activeFurnaceKey'],
      ['activeChestId', 'activeChestId'],
      ['multiplayerInventorySelection', 'multiplayerInventorySelection'],
    ] as const) {
      expect(multiplayerClientContext).toContain(`get ${field}() { return ${variable} }`)
      expect(multiplayerClientContext).toContain(`set ${field}(value) { ${variable} = value }`)
    }
    expect(mainSource).toContain('const inventoryInteractionState = createHostInventoryInteractionState()')
    expect(multiplayerClientContext).toContain('get selectedHotbarIndex() { return inventoryInteractionState.selectedHotbarIndex.get() }')
    expect(multiplayerClientContext).toContain('set selectedHotbarIndex(value) { inventoryInteractionState.selectedHotbarIndex.set(value) }')
    expect(mainSource).toContain('const dialogs = createHostDialogState()')
    expect(multiplayerClientContext).toContain('inventoryOpen: dialogs.inventoryOpen,')
    expect(multiplayerClientContext).toContain('multiplayerChat,')
    expect(multiplayerClientContext).toContain('recordChat: netOverlay.recordChat,')
    expect(multiplayerClientContext).toContain('get multiplayerHandshakeComplete() { return multiplayerHandshakeComplete }')

    const runtimeSetup = mainSource.slice(runtimeCreation, runtimeDestructure)
    for (const callback of [
      'inventoryOpen: dialogs.inventoryOpen,',
      'getInventoryMode: () => inventoryMode,',
      'setInventoryMode: (mode) => { inventoryMode = mode },',
      'getSelectedHotbarIndex: inventoryInteractionState.selectedHotbarIndex.get,',
      'getActiveChestId: () => activeChestId,',
      'setActiveChestId: (id) => { activeChestId = id },',
      'getActiveFurnaceKey: () => activeFurnaceKey,',
      'getMultiplayerInventorySelection: () => multiplayerInventorySelection,',
      'setMultiplayerInventorySelection: (selection) => { multiplayerInventorySelection = selection },',
    ]) {
      expect(runtimeSetup).toContain(callback)
    }
    expect(runtimeSetup).toContain('sendInventoryCommand,')
    expect(runtimeSetup).toContain('requestCrafting,')
    expect(runtimeSetup).toContain('sendFacilityCommand,')
  })

  it('routes the frame Escape and session disposal through the pause menu adapter', () => {
    const pauseInstallation = positionOf(mainSource, 'const pauseMenu = installPlayerPauseMenu({')
    const lifecycle = positionOf(mainSource, '= installPlayerLifecycle({')
    const tickStart = positionOf(mainSource, 'const tick = (() => {')
    expect(pauseInstallation).toBeLessThan(lifecycle)
    expect(positionOf(mainSource, 'pauseMenu,', lifecycle)).toBeLessThan(tickStart)
    expect(positionOf(mainSource, 'handlePauseRequest: pauseMenu.handleEscape,', tickStart)).toBeGreaterThan(tickStart)
    expect(frameInputSource).toContain('context.handlePauseRequest()')
  })

  it('runs the frame presentation once, right after the gameplay step, in place of the overlay call', () => {
    const tickStart = positionOf(mainSource, 'const tick = (() => {')
    const frameCall = positionOf(mainSource, 'return runHostSessionFrame({', tickStart)
    const frameCallEnd = positionOf(mainSource, '\n    })', frameCall)
    expect(mainSource.slice(frameCall, frameCallEnd)).toContain('h5c: h5cTickContext,')
    const gameplay = positionOf(hostFrameSource, 'yield* runTickPostFrameGameplay(context.h5c,')
    const presentation = positionOf(hostFrameSource, 'yield* runFramePresentation(')
    const music = positionOf(hostFrameSource, 'yield* updateHostMusic(context.music,')
    expect(gameplay).toBeLessThan(presentation)
    expect(presentation).toBeLessThan(music)
    expect(hostFrameSource.indexOf('yield* runFramePresentation(', presentation + 1)).toBe(-1)
    expect(mainSource).not.toContain('yield* runFramePresentation(')
    expect(mainSource).toContain('updateDebugOverlay: debugOverlay.update,')
    expect(hostFrameSource).toContain('{ ...context.h5c, updateDebugOverlay: context.updateDebugOverlay }')
    // The presentation step updates the debug overlay; a second direct call
    // would update it twice per frame.
    expect(mainSource).not.toContain('runTickDebugOverlayFrame')
    expect(hostFrameSource).not.toContain('runTickDebugOverlayFrame')
  })

  it('keeps inventory input gated before calling the extracted runtime', () => {
    const tickStart = positionOf(frameInputSource, 'export const runTickFrameInput = (')
    const tickInput = frameInputSource.slice(
      tickStart,
      positionOf(frameInputSource, 'if (!dead && !overlayOpen && !state.inventoryOpen.get() && !state.tradeOpen.get()) {', tickStart),
    )
    const deadGate = positionOf(tickInput, '!dead &&')
    const bowGate = positionOf(tickInput, '!context.bowInteractionLocked()')
    const openInput = positionOf(tickInput, "wasActionJustTriggered('openInventory', frameInput)")
    const runtimeCall = positionOf(tickInput, [
      'context.setInventoryOpen(',
      '      !state.inventoryOpen.get(),',
      "      context.isCreativeMode && context.multiplayer === undefined ? 'creative' : 'player',",
      '    )',
    ].join('\n'))

    expect(deadGate).toBeLessThan(bowGate)
    expect(bowGate).toBeLessThan(openInput)
    expect(openInput).toBeLessThan(runtimeCall)
  })

  it('preserves workstation setup and container command ordering before opening each screen', () => {
    const crafting = positionOf(postFrameGameplaySource, "route?.kind === 'craftingTable'")
    const craftingOpen = positionOf(postFrameGameplaySource, "setInventoryOpen(true, 'craftingTable')")
    expect(crafting).toBeLessThan(craftingOpen)

    const furnaceStart = positionOf(postFrameGameplaySource, "route?.kind === 'furnace'")
    const furnaceEnd = positionOf(postFrameGameplaySource, "route?.kind === 'storage'", furnaceStart)
    const furnaceRoute = postFrameGameplaySource.slice(furnaceStart, furnaceEnd)
    const activeFurnaceUpdate = furnaceRoute.includes('h5bState.activeFurnaceKey.set(key)')
      ? 'h5bState.activeFurnaceKey.set(key)'
      : 'activeFurnaceKey = key'
    expect(positionOf(furnaceRoute, 'furnaceStates.set(key,')).toBeLessThan(
      positionOf(furnaceRoute, activeFurnaceUpdate),
    )
    expect(positionOf(furnaceRoute, activeFurnaceUpdate)).toBeLessThan(
      positionOf(furnaceRoute, "setInventoryOpen(true, 'furnace')"),
    )

    const storageRoute = postFrameGameplaySource.slice(
      furnaceEnd,
      positionOf(postFrameGameplaySource, 'const inventoryBeforeUse', furnaceEnd),
    )
    const containerCommandStart = positionOf(storageRoute, 'if (container !== undefined && sendFacilityCommand({')
    const containerCommandOpen = positionOf(storageRoute, "action: { _tag: 'open' }")
    const containerCommandEnd = positionOf(storageRoute, '})) {', containerCommandOpen)
    expect(storageRoute).toContain("_tag: 'ContainerCommand'")
    expect(storageRoute).toContain('containerId: id,')
    expect(containerCommandStart).toBeLessThan(containerCommandOpen)
    const activeChestUpdate = storageRoute.includes('h5bState.activeChestId.set(id)')
      ? 'h5bState.activeChestId.set(id)'
      : 'activeChestId = id'
    expect(containerCommandOpen).toBeLessThan(containerCommandEnd)
    expect(containerCommandEnd).toBeLessThan(positionOf(storageRoute, activeChestUpdate))
    expect(positionOf(storageRoute, activeChestUpdate))
      .toBeLessThan(positionOf(storageRoute, "setInventoryOpen(true, 'chest')"))
  })
})
