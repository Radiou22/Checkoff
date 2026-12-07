// Rapport de couverture lisible dans la CI : un tableau par application et par fichier, écrit dans
// le résumé du job GitHub Actions et dans coverage-report.md (repris en commentaire de la PR).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

interface Metric {
  pct: number;
  total: number;
}

interface Summary {
  branches: Metric;
  functions: Metric;
  lines: Metric;
  statements: Metric;
}

const apps = ['api', 'job-runner', 'receipt', 'front'];
const threshold = 90;
const root = process.cwd();

function cell(metric: Metric, gated: boolean): string {
  // Fichier entièrement exclu (`v8 ignore`, démarrage du processus) : rien à mesurer.
  if (metric.total === 0) return '—';
  const value = `${metric.pct.toFixed(2)} %`;
  if (!gated) return value;
  return metric.pct >= threshold ? `✅ ${value}` : `❌ ${value}`;
}

function row(name: string, summary: Summary): string {
  return `| ${name} | ${cell(summary.lines, true)} | ${cell(summary.statements, true)} | ${cell(summary.branches, false)} | ${cell(summary.functions, false)} |`;
}

const header = [
  '| Fichier | Lignes | Instructions | Branches | Fonctions |',
  '| --- | ---: | ---: | ---: | ---: |',
];
const sections = [
  '<!-- checkoff-coverage -->',
  '## Couverture des tests',
  '',
  `Seuil bloquant : **${String(threshold)} %** des lignes et des instructions par application.`,
  '',
];
let passed = true;

for (const app of apps) {
  const file = path.join(root, 'apps', app, 'coverage', 'coverage-summary.json');
  if (!existsSync(file)) {
    passed = false;
    sections.push(
      `### ${app}`,
      '',
      '❌ Aucun rapport : les tests n’ont pas produit de couverture.',
      '',
    );
    continue;
  }
  const report = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Summary>;
  const { total, ...files } = report;
  if (!total) throw new Error(`Rapport sans total pour ${app}.`);
  const ok = total.lines.pct >= threshold && total.statements.pct >= threshold;
  passed &&= ok;
  const prefix = path.join(root, 'apps', app) + path.sep;
  const rows = Object.entries(files)
    .map(([name, summary]) => row(name.replace(prefix, ''), summary))
    .toSorted((a, b) => a.localeCompare(b));
  sections.push(
    `### ${ok ? '✅' : '❌'} ${app}`,
    '',
    ...header,
    row('**Total**', total),
    ...rows,
    '',
  );
}

sections.push(
  passed ? '**Seuil atteint.**' : '**Seuil non atteint : la PR ne peut pas être fusionnée.**',
);
const markdown = `${sections.join('\n')}\n`;
writeFileSync(path.join(root, 'coverage-report.md'), markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
process.stdout.write(markdown);
