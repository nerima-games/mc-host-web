import { Schema } from 'effect'
import { makeQaNamespaces, makeQaOperation } from './qa-surface'
import type { HitFeedbackSnapshot } from './tick/hit-feedback'

export const makeHitFeedbackNamespace = (snapshot: () => HitFeedbackSnapshot): ReturnType<typeof makeQaNamespaces> =>
  makeQaNamespaces([{
    namespace: 'hitFeedback', command: {}, observe: { snapshot: makeQaOperation('snapshot', Schema.Null, snapshot) },
  }])
