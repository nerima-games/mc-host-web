import { describe, expect, it, vi } from 'vitest'

import { createGameWebGlContext } from '../apps/web/webgl-context'

const fixture = (renderer: unknown, options: { debug?: boolean; probe?: boolean; webgl2?: boolean } = {}) => {
  const loseContext = vi.fn()
  const getParameter = vi.fn(() => renderer)
  const probe = {
    getExtension: vi.fn((name: string) => name === 'WEBGL_debug_renderer_info'
      ? options.debug === false ? null : { UNMASKED_RENDERER_WEBGL: 37446 }
      : { loseContext }),
    getParameter,
  }
  const probeGetContext = vi.fn((kind: string) => options.probe === false || (kind === 'webgl2' && options.webgl2 === false) ? null : probe)
  const actual = {}
  const actualGetContext = vi.fn((kind: string) => kind === 'webgl2' && options.webgl2 === false ? null : actual)
  const canvas = {
    ownerDocument: { createElement: vi.fn(() => ({ getContext: probeGetContext })) },
    getContext: actualGetContext,
  } as unknown as HTMLCanvasElement
  return { canvas, actual, actualGetContext, probeGetContext, loseContext, getParameter }
}

describe('createGameWebGlContext', () => {
  it.each([
    ['SwiftShader Device', true],
    ['LLVMPIPE', true],
    ['softpipe', true],
    ['Software Rasterizer', true],
    ['Apple M4 Max', false],
    ['NVIDIA GeForce', false],
    ['', false],
    [null, false],
  ])('classifies %s and preserves the other context attributes', (renderer, software) => {
    const f = fixture(renderer)
    expect(createGameWebGlContext(f.canvas)).toEqual({ context: f.actual, softwareRenderer: software })
    expect(f.probeGetContext).toHaveBeenCalledWith('webgl2')
    expect(f.actualGetContext).toHaveBeenCalledWith(...(software ? ['webgl2', { antialias: false }] : ['webgl2']))
    expect(f.loseContext).toHaveBeenCalledExactlyOnceWith()
  })

  it('uses WebGL1 in the probe and the game when WebGL2 is unavailable', () => {
    const f = fixture('SwiftShader', { webgl2: false })
    expect(createGameWebGlContext(f.canvas)).toEqual({ context: f.actual, softwareRenderer: true })
    expect(f.probeGetContext.mock.calls).toEqual([['webgl2'], ['webgl']])
    expect(f.actualGetContext.mock.calls).toEqual([['webgl2', { antialias: false }], ['webgl', { antialias: false }]])
    expect(f.loseContext).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps the default context when renderer information is unavailable and releases the probe', () => {
    const f = fixture('SwiftShader', { debug: false })
    expect(createGameWebGlContext(f.canvas)).toEqual({ context: f.actual, softwareRenderer: false })
    expect(f.actualGetContext).toHaveBeenCalledExactlyOnceWith('webgl2')
    expect(f.getParameter).not.toHaveBeenCalled()
    expect(f.loseContext).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps the default context when the probe cannot be created', () => {
    const f = fixture(null, { probe: false })
    expect(createGameWebGlContext(f.canvas)).toEqual({ context: f.actual, softwareRenderer: false })
    expect(f.probeGetContext.mock.calls).toEqual([['webgl2'], ['webgl']])
    expect(f.actualGetContext).toHaveBeenCalledExactlyOnceWith('webgl2')
    expect(f.loseContext).not.toHaveBeenCalled()
  })

  it('releases the probe if reading the renderer throws', () => {
    const f = fixture('SwiftShader')
    f.getParameter.mockImplementationOnce(() => { throw new Error('renderer read failed') })
    expect(createGameWebGlContext(f.canvas)).toEqual({ context: f.actual, softwareRenderer: false })
    expect(f.actualGetContext).toHaveBeenCalledExactlyOnceWith('webgl2')
    expect(f.loseContext).toHaveBeenCalledExactlyOnceWith()
  })
})
