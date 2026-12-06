export const createGameWebGlContext = (canvas: HTMLCanvasElement): {
  readonly context: WebGL2RenderingContext | WebGLRenderingContext | null
  readonly softwareRenderer: boolean
} => {
  const probeCanvas = canvas.ownerDocument.createElement('canvas')
  const probe = probeCanvas.getContext('webgl2') ?? probeCanvas.getContext('webgl')
  let softwareRenderer = false
  if (probe !== null) {
    try {
      const info = probe.getExtension('WEBGL_debug_renderer_info')
      const renderer: unknown = info === null ? null : probe.getParameter(info.UNMASKED_RENDERER_WEBGL)
      softwareRenderer = typeof renderer === 'string' && /swiftshader|software|llvmpipe|softpipe/iu.test(renderer)
    } catch {
      softwareRenderer = false
    } finally {
      probe.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
  const context = softwareRenderer
    ? canvas.getContext('webgl2', { antialias: false }) ?? canvas.getContext('webgl', { antialias: false })
    : canvas.getContext('webgl2') ?? canvas.getContext('webgl')
  return { context, softwareRenderer }
}
