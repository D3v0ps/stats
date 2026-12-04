// Recognition: which saved templates fit a dropped workbook. A template with a
// sheet hint is tried on that sheet, others on the default sheet. Every sheet
// with a compatible template becomes a job that runs by itself (one per dataset
// when templates for several datasets read the same sheet); a sheet that
// resembles a template (or has a template of its own) but changed becomes "the
// file has changed"; a file that resembles nothing becomes a new report type to
// map. Other visible sheets laid out like a sheet that is handled (the second
// company's budget sheet) become new report types too, so no sheet is skipped
// without the user seeing it. A template whose header row was picked by hand is
// matched against the sheet read at that row. Templates with the same headers
// but different fixed companies (one per company) are told apart by the company
// the file itself names; a file that clearly names one company is never run with
// a template fixed to the other, unless the template's own sheet is named after
// its company (a budget workbook with one sheet per company).
import type { CompanyCode, CompanySource, SignatureDiff, Step } from "@/lib/contracts";
import { normalizeHeader } from "@/lib/core/normalize";
import { isYearSheetName } from "@/lib/ingest/header-detect";
import {
  diffSignature,
  matchTemplates,
  suggestCompany,
  type CompanySuggestion,
} from "@/lib/ingest/recognize";
import { proposeRenames } from "./drift";
import type { QueueItem } from "./queue";
import { stepInputs, stepOutputs } from "./steps";

export interface RecognitionTemplate {
  id: string;
  name: string;
  datasetKey: string;
  kind: "table" | "cases" | "sie";
  version: number;
  headerSignature: string[];
  sheetHint?: string;
  updatedAt?: string;
  /** 0-based header row saved with the template (picked by hand). */
  headerRow?: number;
  /** The company every row is booked to, when the template fixes one. */
  company?: CompanyCode;
  /** Columns of the signature that feed the template's measures (followed through its steps). */
  measureColumns?: string[];
}

/**
 * What happens with a sheet. `signature` is set when the template was matched on
 * its own header row: the sheet's signature at that row.
 */
export type Job =
  | {
      kind: "known";
      sheetName: string;
      template: RecognitionTemplate;
      score: number;
      signature?: string[];
    }
  | {
      kind: "drift";
      sheetName: string;
      template: RecognitionTemplate;
      score: number;
      diff: SignatureDiff;
      signature?: string[];
    }
  | {
      kind: "new";
      sheetName: string;
      /** A template the sheet looks like, although every column it reads numbers from is gone. */
      resembles?: RecognitionTemplate;
    };

/** A saved template as the repo returns it (StoredTemplate fits). */
export interface TemplateLike {
  id: string;
  name: string;
  datasetKey: string;
  version: number;
  headerSignature: string[];
  sheetHint?: string;
  updatedAt?: string;
  config: {
    kind: "table" | "cases" | "sie";
    headerRow?: number;
    company?: CompanySource;
    steps?: readonly Step[];
    columns?: readonly { column: string; usage: string }[];
  };
}

/** The signature's columns that feed a table template's measures, followed back through steps. */
function measureSources(t: TemplateLike): string[] {
  if (t.config.kind !== "table" || !t.config.columns) return [];
  const fed = new Set(t.config.columns.filter((c) => c.usage === "measure").map((c) => c.column));
  for (const step of [...(t.config.steps ?? [])].reverse()) {
    if (stepOutputs(step).some((c) => fed.has(c))) for (const c of stepInputs(step)) fed.add(c);
  }
  return t.headerSignature.filter((c) => fed.has(c));
}

export function toRecognitionTemplate(t: TemplateLike): RecognitionTemplate {
  const headerRow = t.config.kind === "sie" ? undefined : t.config.headerRow;
  const company = t.config.company?.kind === "fixed" ? t.config.company.company : undefined;
  const measureColumns = measureSources(t);
  return {
    id: t.id,
    name: t.name,
    datasetKey: t.datasetKey,
    kind: t.config.kind,
    version: t.version,
    headerSignature: t.headerSignature,
    ...(t.sheetHint ? { sheetHint: t.sheetHint } : {}),
    ...(t.updatedAt ? { updatedAt: t.updatedAt } : {}),
    ...(headerRow !== undefined ? { headerRow } : {}),
    ...(company ? { company } : {}),
    ...(measureColumns.length > 0 ? { measureColumns } : {}),
  };
}

/** The queue card's note for a sheet that resembles a template whose numbers are gone. */
export function resemblesNote(template: Pick<RecognitionTemplate, "name">): string {
  return `Liknar mallen ”${template.name}” men saknar dess siffror. Mappa filen som en ny rapporttyp.`;
}

/**
 * How a template's fixed company fits the company a file names (file name, org number,
 * meta lines; see suggestCompany): 1 the same, -1 the other one, 0 when either is open.
 */
export function companyFit(
  template: Pick<RecognitionTemplate, "company">,
  suggested: CompanyCode | undefined,
): -1 | 0 | 1 {
  if (template.company === undefined || suggested === undefined) return 0;
  return template.company === suggested ? 1 : -1;
}

/**
 * From this confidence the company a file names rules out templates fixed to the other
 * company: an org number (0.98), or "MBR", "MB Restart", "Restart", "MB AB" and the like in
 * the file name or meta lines. A bare "Miljonbemanning" is weaker and only ranks.
 */
export const CONFIDENT_COMPANY = 0.85;

/** The template fixes the other company than the one the file confidently names. */
export function contradictsCompany(
  template: Pick<RecognitionTemplate, "company">,
  suggestion: CompanySuggestion | null | undefined,
): boolean {
  return (
    suggestion !== null &&
    suggestion !== undefined &&
    suggestion.confidence >= CONFIDENT_COMPANY &&
    companyFit(template, suggestion.company) < 0
  );
}

/**
 * The template's sheet hint names the company the template fixes ("MB AB", "MB Restart"): on
 * that sheet the sheet, not the file, says which company. A generic name ("Blad1", "Deltagare")
 * is shared by both companies' exports and says nothing.
 */
export function sheetNamesCompany(t: Pick<RecognitionTemplate, "company" | "sheetHint">): boolean {
  return (
    t.company !== undefined &&
    t.sheetHint !== undefined &&
    suggestCompany(t.sheetHint, [])?.company === t.company
  );
}

/** Below this header overlap a file is a new report type, not a changed one. */
export const DRIFT_MIN_SCORE = 0.5;

export interface RecognitionInput {
  defaultSheet: string;
  /** sheet hint -> sheet chosen for it (from the worker's pickSheet). */
  sheetForHint: Record<string, string>;
  /** sheet name -> normalized header signature. */
  signatures: Record<string, string[]>;
  /** sheet name -> header row -> signature read at that row (see templateHeaderRows). */
  signaturesAt?: Record<string, Record<number, string[]>>;
  /** Sheet order of the workbook, for a stable job order. */
  sheetOrder?: string[];
  /** sheet name -> company the file names (suggestCompany), if any. */
  companies?: Record<string, CompanySuggestion | null>;
  templates: readonly RecognitionTemplate[];
}

/** Sheet hints to resolve before recognition. */
export function templateHints(templates: readonly RecognitionTemplate[]): string[] {
  return [
    ...new Set(templates.flatMap((t) => (t.kind !== "sie" && t.sheetHint ? [t.sheetHint] : []))),
  ];
}

/** Header rows to read the sheets at before recognition (templates with a hand-picked row). */
export function templateHeaderRows(
  templates: readonly RecognitionTemplate[],
): { sheetHint?: string; row: number }[] {
  const seen = new Set<string>();
  const out: { sheetHint?: string; row: number }[] = [];
  for (const t of templates) {
    if (t.kind === "sie" || t.headerRow === undefined) continue;
    const key = `${t.sheetHint ?? ""}\u0000${t.headerRow}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...(t.sheetHint ? { sheetHint: t.sheetHint } : {}), row: t.headerRow });
  }
  return out;
}

/** The signature a template is matched with: the sheet read at the template's own header row. */
function signatureFor(
  t: RecognitionTemplate,
  sheet: string,
  input: RecognitionInput,
): { signature: string[]; atRow: boolean } {
  const at = t.headerRow === undefined ? undefined : input.signaturesAt?.[sheet]?.[t.headerRow];
  return at
    ? { signature: at, atRow: true }
    : { signature: input.signatures[sheet]!, atRow: false };
}

/**
 * A template saved on a year sheet ("2026 ") reads the newest year sheet, which pickSheet makes
 * the default sheet, so next year's sheet is read without a new template. pickSheet itself
 * reads a hint as named, so an earlier year stays readable when the user picks it.
 */
export function followsYear(
  t: Pick<RecognitionTemplate, "sheetHint">,
  defaultSheet: string,
): boolean {
  return t.sheetHint !== undefined && isYearSheetName(t.sheetHint) && isYearSheetName(defaultSheet);
}

function sheetOf(t: RecognitionTemplate, input: RecognitionInput): string {
  if (followsYear(t, input.defaultSheet)) return input.defaultSheet;
  return (t.sheetHint && input.sheetForHint[t.sheetHint]) || input.defaultSheet;
}

/**
 * The sheet a template's hint really names. pickSheet falls back to the default
 * sheet when no sheet has the hinted name; such a fallback is not the template's
 * own sheet, unless the template follows the newest year sheet.
 */
function ownSheet(t: RecognitionTemplate, input: RecognitionInput): string | null {
  if (t.kind === "sie" || !t.sheetHint) return null;
  if (followsYear(t, input.defaultSheet)) return input.defaultSheet;
  const sheet = input.sheetForHint[t.sheetHint];
  if (sheet === undefined) return null;
  if (sheet !== input.defaultSheet) return sheet;
  return normalizeHeader(sheet) === normalizeHeader(t.sheetHint) ? sheet : null;
}

/** Decide what happens with a workbook (see the module comment). */
export function planJobs(input: RecognitionInput): Job[] {
  const tableTemplates = input.templates.filter((t) => t.kind !== "sie");
  const bySheet = new Map<string, RecognitionTemplate[]>();
  for (const t of tableTemplates) {
    const sheet = sheetOf(t, input);
    if (!input.signatures[sheet]) continue;
    bySheet.set(sheet, [...(bySheet.get(sheet) ?? []), t]);
  }

  const jobs: Job[] = [];
  for (const [sheet, candidates] of bySheet) {
    const matches = candidates.flatMap((t) => {
      const s = signatureFor(t, sheet, input);
      return matchTemplates(s.signature, [t]).map((m) => ({ m, t, s }));
    });
    const isOwn = (t: RecognitionTemplate) => ownSheet(t, input) === sheet;
    // Without any column the template reads numbers from (under its name or a renamed one the
    // update would offer), the sheet is another report that shares its labels (an hours export
    // next to a sick-leave export): updating the template would book the new numbers as the
    // old metric.
    const lostMeasures = (x: (typeof matches)[number]) => {
      const columns = x.t.measureColumns ?? [];
      const renamed = new Set(proposeRenames(x.m.diff).map((r) => r.from));
      return (
        columns.length > 0 && columns.every((c) => x.m.diff.removed.includes(c) && !renamed.has(c))
      );
    };
    // A sheet's own template is shown as changed however much the sheet changed.
    const resembles = (x: (typeof matches)[number]) =>
      !lostMeasures(x) && (x.m.diff.compatible || x.m.score >= DRIFT_MIN_SCORE || isOwn(x.t));
    // The two companies' exports share headers, so a file that clearly names one company
    // must not be booked with the other's template, however well it matches. A sheet's own
    // template stays when the sheet is named after the template's company.
    const suggestion = input.companies?.[sheet];
    const ruledOut = (x: (typeof matches)[number]) =>
      !(isOwn(x.t) && sheetNamesCompany(x.t)) && contradictsCompany(x.t, suggestion);
    // A sheet that has its own templates (by hint) prefers them over generic ones. The
    // company only decides between otherwise equal matches: one template per company.
    const company = suggestion?.company;
    const ranked = matches
      .filter((x) => !ruledOut(x))
      .sort(
        (a, b) =>
          Number(b.m.diff.compatible) - Number(a.m.diff.compatible) ||
          Number(isOwn(b.t)) - Number(isOwn(a.t)) ||
          Number(Boolean(b.t.sheetHint)) - Number(Boolean(a.t.sheetHint)) ||
          b.m.score - a.m.score ||
          companyFit(b.t, company) - companyFit(a.t, company) ||
          (b.t.updatedAt ?? "").localeCompare(a.t.updatedAt ?? "") ||
          (a.t.id < b.t.id ? -1 : a.t.id > b.t.id ? 1 : 0),
      );
    // One sheet can feed several datasets, each through a template of its own (the monthly
    // reconciliation's hours and its invoicing): the ranking picks one template per dataset.
    const perDataset = new Map<string, (typeof ranked)[number]>();
    for (const x of ranked) if (!perDataset.has(x.t.datasetKey)) perDataset.set(x.t.datasetKey, x);
    const firsts = [...perDataset.values()];
    const at = (x: (typeof ranked)[number]) => (x.s.atRow ? { signature: x.s.signature } : {});
    const known = firsts.filter((x) => x.m.diff.compatible);
    const top = firsts.find((x) => !lostMeasures(x));
    const lookalike = firsts.find(
      (x) => lostMeasures(x) && (x.m.score >= DRIFT_MIN_SCORE || isOwn(x.t)),
    );
    if (known.length > 0) {
      for (const x of known) {
        jobs.push({ kind: "known", sheetName: sheet, template: x.t, score: x.m.score, ...at(x) });
      }
    } else if (top && resembles(top)) {
      // Templates mapped from the same layout for other datasets changed along with it; a
      // template that merely resembles the sheet is not offered on top of the closest one.
      for (const x of firsts) {
        if (x !== top && !diffSignature(top.t.headerSignature, x.t.headerSignature).compatible) {
          continue;
        }
        jobs.push({
          kind: "drift",
          sheetName: sheet,
          template: x.t,
          score: x.m.score,
          diff: x.m.diff,
          ...at(x),
        });
      }
    } else if (lookalike) {
      jobs.push({ kind: "new", sheetName: sheet, resembles: lookalike.t });
    } else if (matches.some((x) => ruledOut(x) && resembles(x))) {
      // Only the other company's template fits: the user maps one for this company.
      jobs.push({ kind: "new", sheetName: sheet });
    }
  }
  if (jobs.length === 0) jobs.push({ kind: "new", sheetName: input.defaultSheet });

  // A sheet with a template of its own is never skipped, even when nothing matches any more.
  for (const t of tableTemplates) {
    const own = ownSheet(t, input);
    if (own && input.signatures[own] && !jobs.some((j) => j.sheetName === own)) {
      jobs.push({ kind: "new", sheetName: own });
    }
  }

  // Sibling sheets: same layout as a handled sheet, but no template of their own. Next to
  // the newest year sheet, the other year sheets are earlier years, not siblings.
  const covered = new Set(jobs.map((j) => j.sheetName));
  const yearJob = jobs.some((j) => isYearSheetName(j.sheetName));
  const order = input.sheetOrder ?? [];
  for (const sheet of order.length > 0 ? order : Object.keys(input.signatures)) {
    const sig = input.signatures[sheet];
    if (covered.has(sheet) || !sig || sig.length === 0) continue;
    if (yearJob && isYearSheetName(sheet)) continue;
    const sameLayout = jobs.some((j) => {
      const handled = input.signatures[j.sheetName];
      return handled !== undefined && diffSignature(handled, sig).compatible;
    });
    if (!sameLayout) continue;
    jobs.push({ kind: "new", sheetName: sheet });
    covered.add(sheet);
  }

  return order.length > 0
    ? jobs.sort((a, b) => order.indexOf(a.sheetName) - order.indexOf(b.sheetName))
    : jobs;
}

/**
 * Whether a just-saved template runs another queued card right away: a new or changed
 * card with compatible headers on the template's sheet, unless the card clearly names
 * the other company than the one the template fixes (that card gets a template of its
 * own). The same rule as planJobs, so a card is treated alike whether it was queued when
 * the template was saved or dropped afterwards.
 */
export function runsWithSavedTemplate(
  template: RecognitionTemplate,
  item: Pick<QueueItem, "status" | "signature" | "sourceSheet" | "suggestions" | "fileId">,
  /** The card the template was saved from: its sheet's other cards are other datasets'. */
  savedFrom?: Pick<QueueItem, "fileId" | "sourceSheet">,
): boolean {
  if ((item.status !== "new" && item.status !== "drift") || !item.signature) return false;
  if (savedFrom?.fileId === item.fileId && savedFrom.sourceSheet === item.sourceSheet) {
    return false;
  }
  if (
    template.sheetHint &&
    item.sourceSheet &&
    item.sourceSheet !== template.sheetHint &&
    !followsYear(template, item.sourceSheet)
  ) {
    return false;
  }
  const namedSheet = item.sourceSheet === template.sheetHint && sheetNamesCompany(template);
  if (!namedSheet && contradictsCompany(template, item.suggestions.company)) return false;
  return diffSignature(template.headerSignature, item.signature).compatible;
}

export interface DriftChange {
  kind: "added" | "removed" | "renamed";
  label: string;
  from?: string;
  to?: string;
  column?: string;
}

/** "Ny kolumn", "Saknad kolumn", "Omdöpt kolumn: från → till", in that order. */
export function driftChanges(diff: SignatureDiff): DriftChange[] {
  return [
    ...diff.added.map((column) => ({ kind: "added" as const, label: "Ny kolumn", column })),
    ...diff.removed.map((column) => ({ kind: "removed" as const, label: "Saknad kolumn", column })),
    ...diff.renamed.map((r) => ({
      kind: "renamed" as const,
      label: "Omdöpt kolumn",
      from: r.from,
      to: r.to,
    })),
  ];
}
