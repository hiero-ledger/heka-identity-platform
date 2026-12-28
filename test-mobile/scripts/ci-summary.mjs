// Writes a per-file summary of a merged Playwright JSON report as a Markdown table, for the
// GitHub job summary. Known bugs are tests marked test.fail() that failed as expected.
// Usage: node scripts/ci-summary.mjs <merged report.json>
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const rows = new Map();

const visit = (suite, file) => {
  for (const spec of suite.specs ?? []) {
    const row = rows.get(file) ?? { passed: 0, knownBugs: 0, failed: 0, flaky: 0, skipped: 0 };
    for (const test of spec.tests) {
      const knownBug = test.annotations.some(annotation => annotation.type === 'fail');
      if (test.status === 'expected') knownBug ? row.knownBugs++ : row.passed++;
      else if (test.status === 'unexpected') row.failed++;
      else if (test.status === 'flaky') row.flaky++;
      else row.skipped++;
    }
    rows.set(file, row);
  }
  for (const child of suite.suites ?? []) visit(child, file);
};
for (const suite of report.suites) visit(suite, suite.file);

const lines = [
  '| File | Passed | Known bugs | Failed | Flaky | Skipped or not run |',
  '|---|---|---|---|---|---|',
];
for (const [file, r] of [...rows].sort()) {
  const mark = r.failed ? ' ❌' : '';
  lines.push(`| ${file}${mark} | ${r.passed} | ${r.knownBugs} | ${r.failed} | ${r.flaky} | ${r.skipped} |`);
}
const minutes = (report.stats.duration / 60_000).toFixed(1);
lines.push('', `Test duration in the merged report: ${minutes} min. The files run in parallel jobs; see each job for its own time.`);
console.log(lines.join('\n'));
