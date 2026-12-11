let frame = 0
let tick = 0

const enabled = () => (globalThis as typeof globalThis & { __eyeDiagnostic?: boolean }).__eyeDiagnostic === true

export const eyeDiagnosticFrame = (edges: ReadonlySet<string>): void => {
  frame += 1
  if (edges.size > 0) eyeDiagnostic('snapshot', { edges: [...edges] })
}

export const eyeDiagnosticTick = (value: number): void => { tick = value }

export const eyeDiagnostic = (event: string, data: unknown): void => {
  if (enabled()) console.info('[eye-diagnostic]', JSON.stringify({ event, frame, tick, time: performance.now(), data }))
}
