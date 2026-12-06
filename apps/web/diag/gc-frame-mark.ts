declare global {
  interface Window { __s04GcTraceActive?: boolean }
}

const enabled = (import.meta as ImportMeta & { env?: { VITE_GC_TRACE?: string } }).env?.VITE_GC_TRACE === '1'

export const markDiagnosticFrame = (): void => {
  if (!enabled || window.__s04GcTraceActive !== true) return
  performance.mark('s04-frame')
  performance.clearMarks('s04-frame')
}
