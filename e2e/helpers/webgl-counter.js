(() => {
  const contexts = new WeakMap()
  const contextList = []
  const extensions = new WeakMap()
  const wrapped = new WeakSet()
  const errors = []
  let active = false
  let nextId = 0
  const ids = new WeakMap()
  const id = (object) => {
    if (object === null) return 0
    if (!ids.has(object)) ids.set(object, ++nextId)
    return ids.get(object)
  }
  const fresh = () => ({ calls: {}, total: 0, triangles: 0, viewportChanges: 0, viewportUnknown: 0, framebufferIds: new Set(), programIds: new Set(), textureIds: new Set(), textureBytes: 0, bufferBytes: 0, unknownTextureBytes: 0, unknownBufferBytes: 0, unsupportedDraws: 0 })
  const bytes = (value) => {
    if (typeof value === 'number') return value
    if (ArrayBuffer.isView(value)) return value.byteLength
    if (value instanceof ArrayBuffer) return value.byteLength
    return null
  }
  const triangleCount = (mode, count) => mode === 4 ? Math.floor(count / 3) : mode === 5 || mode === 6 ? Math.max(0, count - 2) : 0
  const dimensions = (name, args) => {
    if (name === 'texImage2D') return args.length >= 9 ? [args[3], args[4], args[8]] : [args[5]?.width, args[5]?.height, args[5]]
    if (name === 'texSubImage2D') return args.length >= 9 ? [args[4], args[5], args[8]] : [args[6]?.width, args[6]?.height, args[6]]
    if (name === 'compressedTexImage2D') return [args[3], args[4], args[6]]
    if (name === 'compressedTexSubImage2D') return [args[4], args[5], args[7]]
    return [undefined, undefined, undefined]
  }
  const count = (ctx, name, args) => {
    if (!active) return
    const s = ctx.window
    s.total++
    s.calls[name] = (s.calls[name] ?? 0) + 1
    if (/^(draw|multiDraw)/.test(name) && !/^draw(Elements|Arrays)(Instanced)?(ANGLE)?$/.test(name)) s.unsupportedDraws++
    if (name === 'bindFramebuffer') s.framebufferIds.add(id(args[1]))
    if (name === 'useProgram') s.programIds.add(id(args[0]))
    if (name === 'bufferData' || name === 'bufferSubData') {
      const index = name === 'bufferData' ? 1 : 2
      let size = bytes(args[index])
      if (size !== null && ArrayBuffer.isView(args[index]) && args.length > 3) {
        const elementSize = args[index].BYTES_PER_ELEMENT ?? 1
        const offset = Number(args[3] ?? 0) * elementSize
        const length = Number(args[4] ?? 0) * elementSize
        size = length > 0 ? length : Math.max(0, size - offset)
      }
      if (size === null) s.unknownBufferBytes++
      else s.bufferBytes += size
    }
    if (['texImage2D', 'texSubImage2D', 'compressedTexImage2D', 'compressedTexSubImage2D'].includes(name)) {
      const [width, height, data] = dimensions(name, args)
      const sourceBytes = typeof data === 'number' && !name.startsWith('compressed') ? null : bytes(data)
      const size = sourceBytes ?? (Number.isFinite(width) && Number.isFinite(height) ? width * height * 4 : null)
      if (size === null) s.unknownTextureBytes++
      else s.textureBytes += size
      const target = Number(args[0]) >= 0x8515 && Number(args[0]) <= 0x851a ? 0x8513 : Number(args[0])
      const texture = ctx.boundTextures.get(`${ctx.textureUnit}:${target}`)
      if (texture) {
        const textureId = id(texture)
        s.textureIds.add(textureId)
        if (Number.isFinite(width) && Number.isFinite(height)) {
          const previous = ctx.textures.get(textureId)
          ctx.textures.set(textureId, { id: textureId, width: Math.max(width, previous?.width ?? 0), height: Math.max(height, previous?.height ?? 0) })
        }
      }
    }
    if (/^(texImage3D|texSubImage3D|compressedTexImage3D|compressedTexSubImage3D)$/.test(name)) s.unknownTextureBytes++
  }
  const after = (ctx, name, args, result) => {
    if (active && /^draw(Elements|Arrays)(Instanced)?(ANGLE)?$/.test(name)) {
      const elements = name.startsWith('drawElements')
      const countValue = Number(args[elements ? 1 : 2])
      const instances = name.includes('Instanced') ? Number(args[elements ? 4 : 3]) : 1
      ctx.window.triangles += triangleCount(Number(args[0]), countValue) * instances
      ctx.window.framebufferIds.add(id(ctx.drawFramebuffer))
    }
    if (name === 'bindFramebuffer' && (Number(args[0]) === 0x8d40 || Number(args[0]) === 0x8ca9)) ctx.drawFramebuffer = args[1]
    if (name === 'viewport') {
      const next = args.slice(0, 4).map(Number)
      if (active && ctx.viewport === null) ctx.window.viewportUnknown++
      if (active && ctx.viewport !== null && next.some((value, index) => value !== ctx.viewport[index])) ctx.window.viewportChanges++
      ctx.viewport = next
    }
    if (name === 'activeTexture') ctx.textureUnit = Number(args[0])
    if (name === 'bindTexture') ctx.boundTextures.set(`${ctx.textureUnit}:${Number(args[0])}`, args[1])
    if (name === 'createShader' && result) ctx.shaders.set(result, { type: Number(args[0]), length: null })
    if (name === 'shaderSource' && ctx.shaders.has(args[0])) ctx.shaders.get(args[0]).length = String(args[1]).length
    if (name === 'createProgram' && result) ctx.programs.set(id(result), { id: id(result), shaders: [] })
    if (name === 'attachShader' && args[0] && args[1]) {
      const p = ctx.programs.get(id(args[0]))
      if (p && !p.shaders.includes(args[1])) p.shaders.push(args[1])
    }
    if (name === 'getExtension' && result) registerExtension(ctx, result)
    if (!active && ['texImage2D', 'texSubImage2D', 'compressedTexImage2D', 'compressedTexSubImage2D'].includes(name)) {
      const [width, height] = dimensions(name, args)
      const target = Number(args[0]) >= 0x8515 && Number(args[0]) <= 0x851a ? 0x8513 : Number(args[0])
      const texture = ctx.boundTextures.get(`${ctx.textureUnit}:${target}`)
      if (texture && Number.isFinite(width) && Number.isFinite(height)) {
        const textureId = id(texture)
        const previous = ctx.textures.get(textureId)
        ctx.textures.set(textureId, { id: textureId, width: Math.max(width, previous?.width ?? 0), height: Math.max(height, previous?.height ?? 0) })
      }
    }
  }
  const wrapPrototype = (prototype, extension) => {
    if (!prototype || wrapped.has(prototype)) return
    wrapped.add(prototype)
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (name === 'constructor') continue
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
      if (typeof descriptor?.value !== 'function') continue
      const original = descriptor.value
      try {
        Object.defineProperty(prototype, name, { ...descriptor, value: function (...args) {
          const ctx = extension ? extensions.get(this) : contexts.get(this)
          if (ctx) try { count(ctx, name, args) } catch (error) { errors.push(`count:${name}:${String(error)}`) }
          const result = Reflect.apply(original, this, args)
          if (ctx) try { after(ctx, name, args, result) } catch (error) { errors.push(`metadata:${name}:${String(error)}`) }
          return result
        } })
      } catch (error) { errors.push(`wrap:${name}:${String(error)}`) }
    }
  }
  const registerExtension = (ctx, value) => {
    extensions.set(value, ctx)
    for (let prototype = value; prototype && prototype !== Object.prototype; prototype = Object.getPrototypeOf(prototype)) wrapPrototype(prototype, true)
  }
  if (globalThis.WebGLRenderingContext) wrapPrototype(WebGLRenderingContext.prototype, false)
  if (globalThis.WebGL2RenderingContext) wrapPrototype(WebGL2RenderingContext.prototype, false)
  const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'getContext')
  const getContext = descriptor.value
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { ...descriptor, value: function (...args) {
    const result = Reflect.apply(getContext, this, args)
    if (result && (args[0] === 'webgl2' || args[0] === 'webgl' || args[0] === 'experimental-webgl')) {
      try {
        if (!contexts.has(result)) {
          const ctx = { id: ++nextId, gl: result, canvas: this, kind: args[0], requests: [], window: fresh(), viewport: null, drawFramebuffer: null, textureUnit: 0x84c0, boundTextures: new Map(), textures: new Map(), shaders: new WeakMap(), programs: new Map() }
          contexts.set(result, ctx)
          contextList.push(ctx)
        }
        const options = args[1]
        const requested = options == null ? null : Object.fromEntries(['antialias', 'alpha', 'depth', 'stencil', 'preserveDrawingBuffer', 'powerPreference'].filter((key) => key in options).map((key) => [key, options[key]]))
        contexts.get(result).requests.push({ kind: args[0], requested })
      } catch (error) { errors.push(`context:${String(error)}`) }
    }
    return result
  } })
  const snapshot = (ctx) => {
    const gl = ctx.gl
    const s = ctx.window
    return {
      id: ctx.id, canvasId: ctx.canvas.id, kind: ctx.kind,
      calls: s.calls, total: s.total, triangles: s.triangles, viewportChanges: s.viewportChanges, viewportUnknown: s.viewportUnknown,
      framebufferIds: [...s.framebufferIds], programIds: [...s.programIds], textureIds: [...s.textureIds],
      textureBytes: s.textureBytes, bufferBytes: s.bufferBytes, unknownTextureBytes: s.unknownTextureBytes, unknownBufferBytes: s.unknownBufferBytes, unsupportedDraws: s.unsupportedDraws,
      context: { attributes: gl.getContextAttributes(), renderer: (() => { const ext = gl.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null })(), requests: ctx.requests, drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], dpr: devicePixelRatio, clientSize: [ctx.canvas.clientWidth, ctx.canvas.clientHeight], maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), textures: [...ctx.textures.values()], programs: [...ctx.programs.values()].map((p) => ({ id: p.id, fragmentLengths: p.shaders.map((shader) => ctx.shaders.get(shader)).filter((shader) => shader?.type === 0x8b30).map((shader) => shader.length) })) },
    }
  }
  globalThis.__s04WebGL = {
    begin: () => { for (const ctx of contextList) ctx.window = fresh(); active = true },
    end: () => { active = false; return { contexts: contextList.filter((ctx) => ctx.canvas.id === 'game-canvas').map(snapshot), createdContexts: contextList.map((ctx) => ({ id: ctx.id, canvasId: ctx.canvas.id, kind: ctx.kind, requests: ctx.requests })), errors: [...errors], softwareRenderer: globalThis.__s04SoftwareRenderer ?? null } },
  }
})()
