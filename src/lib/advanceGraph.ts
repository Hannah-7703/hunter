import { readNoteOperation } from './noteOperations';
import { cacheGraph, claimGraph, cleanupGraph, commitGraph, decodeGraphSnapshot, failGraph, refreshGraphSnapshot, withScatterTypes } from './graphOperations';
import { clusterScatters, clusterValidationFailureCode, GraphAnalysisError, matchThemes } from './analyzeGraph';
import { ClusterValidationError, GraphResponseError, newCandidates, parseClusters, parseThemeMatches, scatterCandidates, type ClusterResult, type ThemeMatch } from '@/shared/graphAnalysis';
import { buildGraphPlan, retainValidClusterGroups } from '@/shared/graphPlan';
import { NoteOperationError } from './noteOperations';
import { logError, logInfo } from './logger';

const graphRoute = '/api/operations/:operationId/graph';

function themeContext(snapshot: ReturnType<typeof decodeGraphSnapshot>) {
  return snapshot.themes.map(theme => ({ id: theme.id, title: theme.title, semanticSummary: theme.semanticSummary }));
}

export async function advanceGraph(userId: string, operationId: string) {
  const lease = await claimGraph(userId, operationId);
  if (!lease) return null;
  if (!lease.claimed) {
    const status = await readNoteOperation(userId, operationId);
    if (status?.stage === 'completed') await cleanupGraph(userId, operationId).catch(() => undefined);
    return status;
  }
  let committing = false;
  let savedMatches = lease.cachedMatches as { context?: unknown; matches?: unknown } | null;
  let savedCluster = lease.attempt?.result;
  let rawSnapshot = lease.snapshot;
  const preparePlan = async () => {
    let snapshot = decodeGraphSnapshot(rawSnapshot);
    let matches: ThemeMatch[] = [];
    const loadMatches = async () => {
      const context = themeContext(snapshot);
      if (savedMatches && JSON.stringify(savedMatches.context) === JSON.stringify(context)) {
        matches = parseThemeMatches({ matches: savedMatches.matches }, snapshot.keyPoints, snapshot.themes);
      } else {
        matches = await matchThemes(snapshot.keyPoints, snapshot.themes);
        savedMatches = { context, matches };
        return cacheGraph(userId, operationId, lease, 'matches', savedMatches);
      }
      return true;
    };
    if (lease.phase === 'initial' && !await loadMatches()) return false;

    // AI matching may take seconds. Read current coordinates before planning.
    const refreshed = await refreshGraphSnapshot(userId, operationId, lease);
    if (refreshed == null) return false;
    rawSnapshot = refreshed;
    snapshot = decodeGraphSnapshot(refreshed);
    if (lease.phase === 'initial' && !await loadMatches()) return false;

    let cluster: ClusterResult | null = null;
    if (lease.attempt) {
      const captured = decodeGraphSnapshot(lease.attempt.captured.snapshot);
      const candidates = [...(lease.attempt.captured.phase === 'initial' ? newCandidates(captured) : []), ...scatterCandidates(captured)];
      const result = savedCluster == null
        ? await clusterScatters(candidates.length >= 2 ? await withScatterTypes(userId, candidates) : candidates, lease.attempt.previousErrorCode)
        : parseClusters(savedCluster, candidates);
      if (savedCluster == null && !await cacheGraph(userId, operationId, lease, 'cluster', result)) return false;
      savedCluster = result;
      const current = [...(lease.phase === 'initial' ? newCandidates(snapshot) : []), ...scatterCandidates(snapshot)];
      cluster = retainValidClusterGroups(result, candidates, current);
    }
    const plan = buildGraphPlan(snapshot, lease.phase, matches, cluster, lease.attempt?.id ?? operationId);
    return cacheGraph(userId, operationId, lease, 'plan', { phase: lease.phase, graphVersion: lease.graphVersion, plan });
  };
  try {
    if (lease.cachedPlan == null && !await preparePlan()) return readNoteOperation(userId, operationId);
    committing = true;
    let result = await commitGraph(userId, operationId, lease);
    if (result === 'RELOCATION_CHANGED') {
      // The RPC discarded the stale plan. Replan once under the same lease,
      // without claiming the operation again or spending another retry.
      logInfo('GRAPH_COMMIT_REPLANNING', { route: graphRoute, failureCode: result });
      committing = false;
      if (!await preparePlan()) {
        logInfo('GRAPH_REPLAN_INTERRUPTED', { route: graphRoute });
        return readNoteOperation(userId, operationId);
      }
      committing = true;
      result = await commitGraph(userId, operationId, lease);
    }
    if (result !== 'COMMITTED') {
      logInfo('GRAPH_COMMIT_REJECTED', { route: graphRoute, failureCode: result });
      await failGraph(userId, operationId, lease, 'GRAPH_CONTEXT_CHANGED');
    }
  } catch (error) {
    const code = error instanceof GraphAnalysisError ? error.code : error instanceof GraphResponseError ? 'GRAPH_INVALID_RESPONSE' : 'RESULT_SAVE_FAILED';
    if (error instanceof ClusterValidationError) {
      logError('GRAPH_CLUSTER_VALIDATION_FAILED', {
        route: graphRoute, errorType: 'AI_FATAL', failureCode: code,
        validationRule: error.validationRule, candidateCount: error.candidateCount, affectedCount: error.affectedCount,
      });
    }
    if (error instanceof NoteOperationError && error.databaseCode) {
      logError(committing ? 'GRAPH_COMMIT_DATABASE_FAILED' : 'GRAPH_PERSIST_DATABASE_FAILED', {
        route: graphRoute, errorType: 'UNEXPECTED', failureCode: code, databaseCode: error.databaseCode,
      });
    }
    // Older databases omit this key and only accept the generic failure code.
    const persistedCode = error instanceof ClusterValidationError && lease.attempt?.previousErrorCode !== undefined
      ? clusterValidationFailureCode(error.validationRule) : code;
    await failGraph(userId, operationId, lease, persistedCode);
  }
  const status = await readNoteOperation(userId, operationId);
  // Cleanup is after the result transaction and cannot turn success into a failure.
  if (status?.stage === 'completed') await cleanupGraph(userId, operationId).catch(() => undefined);
  return status;
}
