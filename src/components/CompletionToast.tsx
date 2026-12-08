'use client';
import type { CompletionNotice } from '@/shared/completionNotice';

export function CompletionToast({ message, completion }: {
  message?: string; completion?: CompletionNotice;
}) {
  if (!message && !completion) return null;
  return <div className="workspace-notice" role="status"><span>{message || completion?.text}</span></div>;
}
