import {
  createDimensionTravelView,
  createEndingView,
  createSleepOverlayView,
  ScreenIndexSchema,
  ScreenNumberSchema,
  ScreenQuantitySchema,
  UiMessageTextSchema,
  type DomElement,
  type DomElementFactory,
  type SleepBlock,
  type SleepOverlayModel,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import type { BedSleepDecision } from '@nerima-games/mx-gameplay'
import { Schema } from 'effect'

import type { OwnerBackedPlayer } from '../owner-backed-services'

export const SLEEP_SECS = 5
export const MONSTER_RADIUS = 8
const BLOCKED_TOAST_SECS = 3
/** Loaded per presented frame, so the progress bar is drawn between batches. */
export const TRAVEL_CHUNKS_PER_FRAME = 4

const quantity = Schema.decodeUnknownSync(ScreenQuantitySchema)
const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const screenNumber = Schema.decodeUnknownSync(ScreenNumberSchema)
const screenIndex = Schema.decodeUnknownSync(ScreenIndexSchema)

export type BedRefusal = Extract<BedSleepDecision, { readonly _tag: 'SleepRejected' }>['reason']

export type SleepFrame = {
  readonly sleeping: boolean
  readonly asleep: number
  readonly required: number
  readonly awake: ReadonlyArray<string>
  readonly deltaSecs: number
}

/** An overlay that takes over input while it is open, like a gameplay screen does. */
export type SessionModal = {
  readonly isOpen: () => boolean
  /** Escape, or a pause request while the pointer is free. */
  readonly dismiss: () => void
}

export type HostSleepOverlay = {
  readonly update: (frame: SleepFrame) => void
  readonly refuse: (reason: BedRefusal) => void
  /** True once per bed: the second use of the same out-of-overworld bed goes through. */
  readonly confirmBedUse: (bedKey: string) => boolean
  readonly takeWakeRequest: () => boolean
}

export type TravelArrival = {
  readonly destination: 'overworld' | 'nether' | 'end'
  readonly x: number
  readonly z: number
  /** Where to put the player back if the destination cannot be loaded; absent when nothing was left behind. */
  readonly departure?: {
    readonly pose: Parameters<OwnerBackedPlayer['restore']>[0]
    readonly dimension: Parameters<OwnerBackedPlayer['restore']>[1]
  } | undefined
}

export type HostTravelOverlay = {
  /** The time stood in a portal, or `undefined` outside one. */
  readonly portalWait: (elapsedSecs: number | undefined) => void
  /** Holds the simulation until `progress` reports every chunk resident. */
  readonly begin: (arrival: TravelArrival) => void
  readonly pending: () => TravelArrival | undefined
  readonly progress: (done: number, total: number, hold?: boolean) => void
  readonly cancel: () => void
}

export type EndingSummary = {
  readonly playTicks: number
  readonly days: number
  readonly blocksMined: number
  readonly deaths: number
}

export type HostEndingOverlay = {
  readonly show: (summary: EndingSummary) => void
  readonly isOpen: () => boolean
}

const TICKS_PER_MINUTE = 20 * 60

export const playTimeText = (playTicks: number, language: UiLanguage): string => {
  const minutes = Math.floor(playTicks / TICKS_PER_MINUTE)
  const hours = Math.floor(minutes / 60)
  return language === 'ja' ? `${hours}時間${minutes % 60}分` : `${hours}h ${minutes % 60}m`
}

export type HostSessionOverlays = {
  readonly ending: HostEndingOverlay
  readonly sleep: HostSleepOverlay
  readonly travel: HostTravelOverlay
  readonly modal: SessionModal
}

const sleepBlockOf = (reason: BedRefusal): SleepBlock => {
  switch (reason) {
    case 'not-night-or-thunder': return { reason: 'NotNight' }
    case 'too-far': return { reason: 'TooFar' }
    case 'obstructed': return { reason: 'Obstructed' }
    case 'wrong-dimension': return { reason: 'WrongDimension' }
    case 'danger-nearby': return { reason: 'MonstersNearby', radius: quantity(MONSTER_RADIUS) }
  }
}

export const sleepOverlayModel = (
  frame: SleepFrame,
  elapsedSecs: number,
  refusal: BedRefusal | undefined,
  language: UiLanguage,
): SleepOverlayModel | undefined => {
  if (!frame.sleeping) return refusal === undefined ? undefined : { state: 'blocked', block: sleepBlockOf(refusal) }
  if (frame.asleep < frame.required) {
    return {
      state: 'waiting',
      asleep: quantity(frame.asleep),
      total: quantity(frame.required),
      awake: text(frame.awake.join(language === 'ja' ? '、' : ', ')),
    }
  }
  return { state: 'sleeping', progress: quantity(Math.min(1, elapsedSecs / SLEEP_SECS)), secs: quantity(SLEEP_SECS) }
}

export const createHostSessionOverlays = (context: {
  readonly factory: DomElementFactory
  readonly parent: DomElement
  readonly language: () => UiLanguage
  readonly motion: () => 'full' | 'reduced'
  readonly releasePointer: () => void
  readonly openCredits: () => void
}): HostSessionOverlays => {
  let sleeping = false
  let elapsedSecs = 0
  let wakeRequested = false
  let refusal: { readonly reason: BedRefusal; readonly remainingSecs: number } | undefined
  let warnedBed: string | undefined
  const requestWake = (): void => { wakeRequested = sleeping }
  const sleepView = createSleepOverlayView(context.factory, context.parent, { wake: requestWake })
  const travelView = createDimensionTravelView(context.factory, context.parent)
  let arrival: TravelArrival | undefined
  let ending = false
  // Appended after the travel view, so it covers the loading screen waiting behind it.
  const endingView = createEndingView(context.factory, context.parent, {
    returnToOverworld: () => {
      ending = false
      endingView.render(undefined)
    },
    openCredits: context.openCredits,
  })
  const renderTravel = (to: TravelArrival, done: number, total: number): void => travelView.render({
    phase: 'travel',
    destination: to.destination,
    done: screenIndex(done),
    total: screenIndex(total),
    x: screenNumber(Math.floor(to.x)),
    z: screenNumber(Math.floor(to.z)),
    singlePlayer: true,
  })

  return {
    ending: {
      show: (summary) => {
        ending = true
        context.releasePointer()
        endingView.render({
          days: quantity(summary.days),
          playTime: text(playTimeText(summary.playTicks, context.language())),
          blocksMined: quantity(summary.blocksMined),
          deaths: quantity(summary.deaths),
        })
      },
      isOpen: () => ending,
    },
    sleep: {
      update: (frame) => {
        if (frame.sleeping && !sleeping) {
          refusal = undefined
          context.releasePointer()
        }
        sleeping = frame.sleeping
        elapsedSecs = sleeping ? elapsedSecs + frame.deltaSecs : 0
        if (refusal !== undefined) {
          const remainingSecs = refusal.remainingSecs - frame.deltaSecs
          refusal = remainingSecs > 0 ? { ...refusal, remainingSecs } : undefined
        }
        sleepView.render(sleepOverlayModel(frame, elapsedSecs, refusal?.reason, context.language()))
      },
      refuse: (reason) => { refusal = { reason, remainingSecs: BLOCKED_TOAST_SECS } },
      confirmBedUse: (bedKey) => {
        const confirmed = warnedBed === bedKey
        warnedBed = confirmed ? undefined : bedKey
        return confirmed
      },
      takeWakeRequest: () => {
        const requested = wakeRequested
        wakeRequested = false
        return requested
      },
    },
    travel: {
      portalWait: (elapsed) => {
        if (arrival !== undefined) return
        travelView.render(elapsed === undefined
          ? undefined
          : { phase: 'portalWait', elapsedSeconds: screenNumber(elapsed), motion: context.motion() })
      },
      begin: (to) => {
        arrival = to
        renderTravel(to, 0, 0)
      },
      pending: () => arrival,
      progress: (done, total, hold = false) => {
        if (arrival === undefined) return
        if (hold || done < total) return renderTravel(arrival, done, total)
        arrival = undefined
        travelView.render(undefined)
      },
      cancel: () => {
        arrival = undefined
        travelView.render(undefined)
      },
    },
    modal: {
      isOpen: () => sleeping || ending,
      // The ending closes only through its own button.
      dismiss: requestWake,
    },
  }
}
