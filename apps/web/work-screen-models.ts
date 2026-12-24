import { VANILLA_FUEL_RULES, type ContainerKind, type FurnaceState } from '@nerima-games/mc-sim'
import {
  ChestStorageMachineDetailSchema,
  FurnaceFuelItemsSchema,
  FurnaceSecondsSchema,
  defaultItemDisplayNameResolver,
  type ChestStorageContainerKind,
  type ChestStorageMachineSnapshot,
  type FurnaceScreenModel,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import type { ItemType } from '@nerima-games/mc-kernel'
import { Result, Schema } from 'effect'
import type { ContainerMachineStatus } from './container-machine-status'

const DEFAULT_COOK_SECS = 10

/** How many more items the fuel can cook, rounded up to a tenth, and the seconds left for the item now cooking. */
export const furnaceReadings = (
  state: Pick<FurnaceState, 'input' | 'fuel' | 'fuelTimeRemainingSecs' | 'cookProgressSecs'>,
  cookDurationSecs: number | undefined,
): Pick<FurnaceScreenModel, 'fuelItemsRemaining' | 'cookingSecondsRemaining'> => {
  const burnSecs = VANILLA_FUEL_RULES.find((rule) => rule.fuel === state.fuel?.item)?.burnTimeSecs ?? 0
  const fuelSecs = state.fuelTimeRemainingSecs + burnSecs * (state.fuel?.count ?? 0)
  return {
    fuelItemsRemaining: Schema.decodeUnknownSync(FurnaceFuelItemsSchema)(
      Math.ceil(fuelSecs * 10 / (cookDurationSecs ?? DEFAULT_COOK_SECS)) / 10,
    ),
    cookingSecondsRemaining: Schema.decodeUnknownSync(FurnaceSecondsSchema)(
      cookDurationSecs === undefined ? 0 : Math.max(0, Math.ceil(cookDurationSecs - state.cookProgressSecs)),
    ),
  }
}

export type ContainerScreen =
  | { readonly screen: 'container'; readonly kind: ChestStorageContainerKind }
  | { readonly screen: 'machine'; readonly kind: ChestStorageMachineSnapshot['kind'] }

export const containerScreenOf = (kind: ContainerKind | undefined): ContainerScreen =>
  kind === 'hopper' || kind === 'dispenser'
    ? { screen: 'machine', kind }
    : { screen: 'container', kind: kind === 'shulker_box' ? 'shulker' : 'chest' }

const bothLanguages = (textIn: (language: UiLanguage) => string): ChestStorageMachineSnapshot['detail'] => {
  const detail = Schema.decodeUnknownSync(ChestStorageMachineDetailSchema)
  return { ja: detail(textIn('ja')), en: detail(textIn('en')) }
}

const nameOf = (item: ItemType) => (language: UiLanguage): string =>
  Result.getOrElse(defaultItemDisplayNameResolver(item, language), () => '')

export const machineReadings = (
  kind: ChestStorageMachineSnapshot['kind'],
  containerId: string,
  status: Pick<ContainerMachineStatus, 'hopper' | 'dispensedItem'>,
): Pick<ChestStorageMachineSnapshot, 'powered' | 'detail'> => {
  if (kind === 'dispenser') {
    const item = status.dispensedItem(containerId)
    return { powered: item !== undefined, detail: bothLanguages(item === undefined ? () => '' : nameOf(item)) }
  }
  const observed = status.hopper(containerId)
  return {
    powered: observed?.powered ?? false,
    detail: bothLanguages(
      observed === undefined
        ? (language) => language === 'ja' ? '下のコンテナ' : 'the container below'
        : observed.target === null
          ? (language) => language === 'ja' ? '真下（コンテナなし）' : 'the space below (no container)'
          : nameOf(observed.target),
    ),
  }
}
