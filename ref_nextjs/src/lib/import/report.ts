export type ImportIssue = { line: number | null; key?: string; reason: string };

export type ImportReport = {
  name: string;
  file: string | null;
  read: number;
  inserted: number;
  skipped: number;
  errors: number;
  skippedDetails: ImportIssue[];
  errorDetails: ImportIssue[];
  notes: string[];
};

export function newReport(name: string, file: string | null): ImportReport {
  return { name, file, read: 0, inserted: 0, skipped: 0, errors: 0, skippedDetails: [], errorDetails: [], notes: [] };
}

export function skip(r: ImportReport, issue: ImportIssue) {
  r.skipped++;
  r.skippedDetails.push(issue);
}

export function fail(r: ImportReport, issue: ImportIssue) {
  r.errors++;
  r.errorDetails.push(issue);
}

export function summarize(r: ImportReport): string {
  return `${r.name.padEnd(22)} lues=${r.read} insérées=${r.inserted} ignorées=${r.skipped} erreurs=${r.errors}` +
    (r.notes.length ? `\n    - ${r.notes.join("\n    - ")}` : "");
}
