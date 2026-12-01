// Builds the text of the "Share report" button. No media bytes: only facts and records.
import type { MethodResult } from '../fetchlab/methods';
import type { ShareRecord } from '../inbox/record';

export interface ReportInput {
  build: string;
  generatedAt: string;
  facts: Record<string, unknown>;
  records: ShareRecord[];
  recordErrors: string[];
  labByUrl: Record<string, MethodResult[]>;
  groupProof: unknown;
  profile: unknown;
  extra?: Record<string, unknown>;
}

export function buildReport(input: ReportInput): string {
  const lines: string[] = [];
  lines.push('TEARSHEET Collector diagnostics report');
  lines.push(`build: ${input.build}`);
  lines.push(`generated: ${input.generatedAt}`);
  lines.push('');
  lines.push('== facts ==');
  lines.push(JSON.stringify(input.facts, null, 1));
  lines.push('');
  lines.push('== signing profile (app) ==');
  lines.push(JSON.stringify(input.profile, null, 1));
  lines.push('');
  lines.push('== App Group proof (app writes, extension writes) ==');
  lines.push(JSON.stringify(input.groupProof, null, 1));
  lines.push('');
  lines.push(`== share records (${input.records.length}) ==`);
  for (const r of input.records) lines.push(JSON.stringify(r));
  for (const e of input.recordErrors) lines.push(`record error: ${e}`);
  lines.push('');
  lines.push('== fetch lab (Instagram) ==');
  const urls = Object.keys(input.labByUrl);
  if (urls.length === 0) lines.push('(not run)');
  for (const u of urls) {
    lines.push(u);
    for (const m of input.labByUrl[u]) lines.push('  ' + JSON.stringify(m));
  }
  if (input.extra) {
    lines.push('');
    lines.push('== extra ==');
    lines.push(JSON.stringify(input.extra, null, 1));
  }
  return lines.join('\n');
}
