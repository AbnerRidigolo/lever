import type { AgentReport } from '@lever/schemas';

import type { ReadLedger, ReadValue } from '../tools/ledger.js';
import {
  checkNumbers,
  resolveCitations,
  toResult,
  type GroundingProblem,
  type GroundingResult,
} from './verify.js';

/**
 * Checks a report (plan D8). Each finding answers for its own citations; `summary` and
 * `caveats` have none in the contract, so they may only repeat numbers cited by some finding.
 */
export function verifyReport(
  report: Pick<AgentReport, 'summary' | 'findings' | 'caveats'>,
  ledger: ReadLedger,
): GroundingResult {
  const citedByFindings: ReadValue[] = [];
  const findingProblems: GroundingProblem[] = [];
  for (const [index, { text, citations }] of report.findings.entries()) {
    const path = `findings[${index}]`;
    const { cited, problems } = resolveCitations(citations, ledger, path);
    citedByFindings.push(...cited);
    findingProblems.push(...problems, ...checkNumbers(text, cited, ledger, path));
  }
  return toResult([
    ...checkNumbers(report.summary, citedByFindings, ledger, 'summary'),
    ...findingProblems,
    ...report.caveats.flatMap((caveat, index) =>
      checkNumbers(caveat, citedByFindings, ledger, `caveats[${index}]`),
    ),
  ]);
}
