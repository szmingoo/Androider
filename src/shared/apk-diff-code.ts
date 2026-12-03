import { diffLines } from 'diff';
import type { ApkMethodEvidence } from './apk-diff';

export function compareCode({ baseline, target }: ApkMethodEvidence) {
  const changes = diffLines(baseline?.replace(/\r\n/g, '\n') ?? '', target?.replace(/\r\n/g, '\n') ?? '', { timeout: 25, maxEditLength: 700 });
  if (!changes) return undefined;
  return { baseline: changes.filter(change => !change.added), target: changes.filter(change => !change.removed) };
}
