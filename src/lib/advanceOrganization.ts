import { cacheOrganization, claimOrganization, commitOrganization, failOrganization, readNoteOperation } from '@/lib/noteOperations';
import { organizeNote, OrganizeNoteError } from '@/lib/organizeNote';
import { parseOrganizedResult, type NoteOperationStatus, type OrganizedResult } from '@/shared/noteOperation';

function validateCachedResult(value: unknown, operationId: string): OrganizedResult {
  // Canonical stored results use null for an absent emotion; the model DTO uses present=false.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    return parseOrganizedResult({ ...record, emotionInsight: record.emotionInsight ?? { present: false, valence: 'neutral' } }, operationId);
  }
  return parseOrganizedResult(value, operationId);
}

/** One bounded request. Raw note + operation must exist; later stages are separate. */
export async function advanceOrganization(userId: string, operationId: string): Promise<NoteOperationStatus | null> {
  const claim = await claimOrganization(userId, operationId);
  if (claim === null) return null;
  if (!claim.claimed) return readNoteOperation(userId, operationId);
  let result: OrganizedResult;
  try {
    result = claim.cachedResult == null
      ? await organizeNote(operationId, claim.original)
      : validateCachedResult(claim.cachedResult, operationId);
  } catch (error) {
    await failOrganization(userId, operationId, claim, error instanceof OrganizeNoteError ? error.code : 'AI_INVALID_RESPONSE');
    return readNoteOperation(userId, operationId);
  }
  try {
    // Persist before result transaction, so a failed commit can reuse the AI response.
    if (claim.cachedResult == null && !await cacheOrganization(userId, operationId, claim, result)) {
      return readNoteOperation(userId, operationId);
    }
    await commitOrganization(userId, operationId, claim);
  } catch {
    // A lost commit response may already have advanced the operation. SQL only marks a
    // still-pending, current lease failed; it cannot roll back a successful commit.
    await failOrganization(userId, operationId, claim, 'RESULT_SAVE_FAILED');
  }
  return readNoteOperation(userId, operationId);
}
