import type { ParserIssue } from '../types';

/** Issues kept per parsed source. Large broken feeds can report millions. */
export const MAX_PARSER_ISSUES = 200;

/** Final entry appended when issues were dropped; carries the dropped count. */
export type ParserIssueSummary = ParserIssue & { omittedCount: number };

export interface IssueSink {
  push(issue: ParserIssue): void;
}

export function createIssueCollector(sourceType: string, limit = MAX_PARSER_ISSUES) {
  const issues: ParserIssue[] = [];
  let total = 0;
  return {
    issues,
    sink: {
      push(issue: ParserIssue) {
        total++;
        if (issues.length < limit) issues.push(issue);
      }
    } satisfies IssueSink,
    get total() { return total; },
    /** Append one summary entry when the list was truncated. */
    finish(): ParserIssue[] {
      const omittedCount = total - issues.length;
      if (omittedCount > 0) {
        const summary: ParserIssueSummary = {
          sourceType, lineNumber: 0, message: `${omittedCount} further issues were not listed.`, omittedCount
        };
        issues.push(summary);
      }
      return issues;
    }
  };
}

/** Total issue count, including entries dropped by the collector. */
export function countParserIssues(issues: readonly ParserIssue[]): number {
  const last = issues.at(-1) as Partial<ParserIssueSummary> | undefined;
  const omitted = typeof last?.omittedCount === 'number' && last.omittedCount > 0 ? last.omittedCount : 0;
  return omitted ? issues.length - 1 + omitted : issues.length;
}
