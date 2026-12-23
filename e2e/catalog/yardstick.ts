/**
 * Cases the verification catalog puts outside the yardstick as a whole row. mc-compose
 * docs/execution/verification-catalog.md: excluded from the DoD-3 denominator, never a pass.
 */
export const OUT_OF_YARDSTICK: readonly string[] = ['t1/G-10', 't1/R-09']

/** Rows that carry the word 基準外 and stay in the denominator. */
export const MARKED_IN_SCOPE: Readonly<Record<string, string>> = {
  't1/M-03': 'only carrots and beetroot are outside; wheat and nether wart stay in scope',
  't1/P-07': 'the row says the wither is implemented, so it is judged',
}
