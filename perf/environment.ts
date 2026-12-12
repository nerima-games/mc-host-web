export type Environment = {
  readonly backend: 'metal' | 'swiftshader' | 'unverified'
  readonly chromeArguments: ReadonlyArray<string>
  readonly renderer: string | null
  readonly vendor: string | null
  readonly userAgent: string
}

export const classifyBackend = (renderer: string | null): Environment['backend'] => {
  if (renderer === null) { return 'unverified' }
  if (/swiftshader/i.test(renderer)) { return 'swiftshader' }
  if (/\bmetal\b/i.test(renderer)) { return 'metal' }
  return 'unverified'
}
