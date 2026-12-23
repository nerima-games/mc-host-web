/** What was read just before the press, and what the press wrote. */
export type SaveQuitEvidence = {
  /** Chunks in the game that hold the change, none of which storage has. */
  readonly unsavedChunks: number
  readonly storedHeadIsInjected: boolean
  readonly checkpointHead: boolean
  readonly dirtyChunks: number
}

/**
 * A press is a sample only if it had `chunks` unsaved changes to write and
 * wrote them all. An earlier save would leave less work: the head would have
 * moved, or the checkpoint copy would already be there.
 */
export const isSample = (evidence: SaveQuitEvidence, chunks: number): boolean =>
  evidence.unsavedChunks === chunks && evidence.storedHeadIsInjected && !evidence.checkpointHead
  && evidence.dirtyChunks >= chunks

const reasonOf = (error: unknown): string => String(error).split('\n')[0]!

/** Runs what follows the press; anything that breaks there is the run's failure. */
export const afterPress = async (steps: () => Promise<void>): Promise<string | null> => {
  try {
    await steps()
    return null
  } catch (error) {
    return `保存して終了を記録できない: ${reasonOf(error)}`
  }
}

/** Writes after every run. A run that breaks anywhere is written as a failed run. */
export const recordRuns = async <Run>(
  count: number,
  measure: () => Promise<Run>,
  failed: (failure: string) => Promise<Run>,
  write: (runs: ReadonlyArray<Run>) => Promise<void>,
): Promise<void> => {
  const runs: Run[] = []
  for (let run = 0; run < count; run += 1) {
    runs.push(await measure().catch((error: unknown) => failed(`run を最後まで測れない: ${reasonOf(error)}`)))
    await write(runs)
  }
}
