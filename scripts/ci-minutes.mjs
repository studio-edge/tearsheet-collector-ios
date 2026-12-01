#!/usr/bin/env node
// Sum of the macOS job minutes of this month (or of the month given as YYYY-MM), from the GitHub Actions runs API.
// Needs gh (signed in). Usage: node scripts/ci-minutes.mjs [YYYY-MM]
// A job is counted when its runner label has "macos" in it; time = completed_at - started_at, rounded up to the minute
// (GitHub bills each job rounded up; macOS minutes count 10 times the Linux minutes for private repositories on a paid plan:
// the free plan gives a number of macOS minutes only as a share of the free minutes, so check the plan with the owner).
import { execFileSync } from 'node:child_process';

const REPO = 'studio-edge/tearsheet-ios';
const month = process.argv[2] ?? new Date().toISOString().slice(0, 7);
const gh = (args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

const runs = gh(['api', `repos/${REPO}/actions/runs?per_page=100&created=>=${month}-01`, '--paginate', '--jq', '[.workflow_runs[] | {id, created_at}]'].filter(Boolean));
const list = Array.isArray(runs) ? runs : [];
let seconds = 0;
let billedMinutes = 0;
const rows = [];
for (const run of list) {
  if (!run.created_at.startsWith(month)) continue;
  const jobs = gh(['api', `repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`, '--jq', '[.jobs[] | {name, labels, started_at, completed_at}]']);
  for (const j of jobs) {
    if (!(j.labels ?? []).some((l) => /macos/i.test(l)) && !/^ios$/.test(j.name)) continue;
    if (!j.started_at || !j.completed_at) continue;
    const sec = (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 1000;
    if (sec < 0) continue;
    seconds += sec;
    billedMinutes += Math.ceil(sec / 60);
    rows.push({ run: run.id, job: j.name, seconds: Math.round(sec) });
  }
}
for (const r of rows) console.log(`run ${r.run} ${r.job}: ${Math.floor(r.seconds / 60)} m ${r.seconds % 60} s`);
console.log(`macOS job time ${month}: ${(seconds / 60).toFixed(1)} min (${billedMinutes} billed minutes, each job rounded up), ${rows.length} job(s)`);
