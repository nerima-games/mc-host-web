import { makeProductionWorldRenderer, type ProductionWorldRenderer } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import type * as THREE from 'three'

import { worldThree } from './host-post-processing'

type MakeRenderer = typeof makeProductionWorldRenderer<
  HTMLCanvasElement,
  THREE.BufferGeometry,
  THREE.MeshBasicMaterial,
  THREE.InstancedBufferGeometry,
  THREE.ShaderMaterial
>

type Build = Effect.Effect<ProductionWorldRenderer<THREE.ShaderMaterial>, Effect.Error<ReturnType<MakeRenderer>>>

const makeRenderer: MakeRenderer = makeProductionWorldRenderer

export const createProductionRenderer = (
  canvas: HTMLCanvasElement,
  atlasTexture: THREE.Texture,
  settings: NonNullable<Parameters<MakeRenderer>[4]>,
  attachCameraObjects: (build: Build) => Effect.Effect<ProductionWorldRenderer<THREE.ShaderMaterial>, unknown>,
): Promise<ProductionWorldRenderer<THREE.ShaderMaterial>> =>
  Effect.runPromise(attachCameraObjects(
    makeRenderer(worldThree, canvas, { width: canvas.clientWidth, height: canvas.clientHeight }, atlasTexture, settings),
  ))
