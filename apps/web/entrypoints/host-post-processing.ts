import type { GraphicsQuality, PostProcessingRenderer, PostProcessingRendererFactory, PostProcessingStep } from '@nerima-games/mc-render'
import { createProductionPostProcessingFactory } from '@nerima-games/mc-render/browser'
import * as THREE from 'three'

const REFRACTION_SAMPLE = /texture2D\(uRefractionMap, (\w+)\)/gu

/**
 * mc-render's world shaders write display colour and leave out three's output
 * step, so they are only right when drawn straight to the canvas. Post-processing
 * works on linear colour and converts once at the end: this makes a world shader
 * write whatever the current target holds, and read the refraction picture back
 * as display colour.
 */
export const withOutputColor = (fragmentShader: string): string => {
  if (!fragmentShader.includes('void main()')) throw new Error('world shader has no main function')
  const samples = fragmentShader.match(REFRACTION_SAMPLE)?.length ?? 0
  if (fragmentShader.includes('uniform sampler2D uRefractionMap') && samples === 0) {
    throw new Error('world shader does not sample its refraction map as expected')
  }
  return `${fragmentShader
    .replace('void main()', 'void writeDisplayColor()')
    .replaceAll(REFRACTION_SAMPLE, 'sRGBTransferOETF(texture2D(uRefractionMap, $1))')}
void main() {
  writeDisplayColor();
  gl_FragColor = linearToOutputTexel(sRGBTransferEOTF(max(gl_FragColor, 0.0)));
}
`
}

/** three compiles one program per output colour space, so the canvas keeps the shader without the conversion's cost. */
const convertForLinearTarget = (program: THREE.WebGLProgramParametersWithUniforms): void => {
  if (program.outputColorSpace === THREE.SRGBColorSpace) return
  program.fragmentShader = withOutputColor(program.fragmentShader)
}

class WorldShaderMaterial extends THREE.ShaderMaterial {
  override readonly onBeforeCompile = convertForLinearTarget
}

/** three as mc-render's world renderer receives it. */
export const worldThree: typeof THREE = { ...THREE, ShaderMaterial: WorldShaderMaterial }

export type PostProcessingObservation = {
  /** Every pass of the last frame besides drawing the scene and writing it out; empty when drawn directly. */
  readonly effects: ReadonlyArray<PostProcessingStep>
  /** `null` when the last frame was drawn directly. */
  readonly refraction: {
    readonly captured: boolean
    /** Share of the screen that water covers. */
    readonly screenRatio: number
    readonly visibleMeshCount: number
  } | null
}

const DIRECT: PostProcessingObservation = { effects: [], refraction: null }

/** Presets without effects are drawn directly, which costs no extra render target. */
export const makeHostPostProcessing = (options: {
  readonly getQuality: () => GraphicsQuality
  readonly getViewport: () => { readonly width: number; readonly height: number }
}): { readonly factory: PostProcessingRendererFactory; readonly observe: () => PostProcessingObservation } => {
  let observation = DIRECT
  return {
    observe: () => observation,
    factory: (surface) => {
      const { renderer, scene, camera } = surface
      if (!(renderer instanceof THREE.WebGLRenderer) || !(scene instanceof THREE.Scene) || !(camera instanceof THREE.Camera)) {
        throw new TypeError('post-processing needs the renderer, scene and camera of three')
      }
      let composed: PostProcessingRenderer | undefined
      const release = (): void => {
        composed?.dispose()
        composed = undefined
      }
      return {
        dispose: release,
        resize: (width, height) => { composed?.resize(width, height) },
        render: (chain) => {
          const effects = chain.filter(({ pass }) => pass !== 'render' && pass !== 'output')
          if (effects.length > 0) {
            composed ??= createProductionPostProcessingFactory({
              ...options,
              onRefraction: ({ captured, water: { screenRatio, visibleMeshCount } }) => {
                observation = { ...observation, refraction: { captured, screenRatio, visibleMeshCount } }
              },
            })(surface)
            observation = { ...observation, effects }
            composed.render(chain)
            return
          }
          release()
          observation = DIRECT
          const pixelRatio = Math.min(options.getQuality().pixelRatioCap, globalThis.devicePixelRatio)
          if (renderer.getPixelRatio() !== pixelRatio) renderer.setPixelRatio(pixelRatio)
          renderer.render(scene, camera)
        },
      }
    },
  }
}
