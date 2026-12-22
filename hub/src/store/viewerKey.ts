import type { Viewer } from './predictionLearning'

export type ScopedViewer = Viewer & { namespace: string }

export const keyOf = (o: ScopedViewer) => JSON.stringify([o.namespace, o.workspaceId, o.userId])
