// Month handling around review: months that have not ended yet, months after a
// file's export date, the export date suggestion for cases files, and the
// month list offered in the period chip.
import type { CompanyCode, IngestResult, Unit } from "@/lib/contracts";
import { parseDateSv } from "@/lib/core/dates-sv";
import { formatNumber, formatValue } from "@/lib/core/format-sv";
import { sha256Hex } from "@/lib/core/hash";
import { addMonths, currentMonth, dateToMonth, formatMonthShort, isMonth } from "@/lib/core/month";
import { factsContentHash } from "@/lib/ingest/run";
import { canonicalLedger } from "@/lib/sie/index";

const COMPANY_ORDER: CompanyCode[] = ["MBAB", "MBR"];

/** Today's date in Europe/Stockholm as YYYY-MM-DD. */
export function todayInStockholm(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Months covered by a result, sorted and unique. */
export function resultMonths(result: Pick<IngestResult, "slices">): string[] {
  return [...new Set(result.slices.map((s) => s.month))].sort();
}

/**
 * Months that have not ended yet in Europe/Stockholm (the current month and
 * later). They are left out of a publish by default: their numbers are partial
 * and would replace complete data until the next export.
 */
export function openMonths(result: Pick<IngestResult, "slices">, now: Date): string[] {
  const current = currentMonth(now);
  return resultMonths(result).filter((m) => m >= current);
}

/** Months after the month of the file's export date (#GEN / chosen export date). */
export function monthsAfterExport(result: Pick<IngestResult, "slices" | "asOfDate">): string[] {
  if (!result.asOfDate) return [];
  const exportMonth = dateToMonth(result.asOfDate);
  return resultMonths(result).filter((m) => m > exportMonth);
}

/** The result without the given months (facts, ledger rows, slices, totals). */
export function withoutMonths(result: IngestResult, months: readonly string[]): IngestResult {
  if (months.length === 0) return result;
  const drop = new Set(months);
  const keep = (m: { month: string }) => !drop.has(m.month);
  const slices = result.slices.filter(keep);
  const out: IngestResult = {
    ...result,
    slices,
    facts: result.facts.filter(keep),
    totals: result.totals.filter(keep),
    companies: COMPANY_ORDER.filter((c) => slices.some((s) => s.company === c)),
  };
  if (result.ledger) out.ledger = { ...result.ledger, rows: result.ledger.rows.filter(keep) };
  return out;
}

// ---- Month guard -------------------------------------------------------------------
//
// Publishing replaces whole months (slices). A month a file holds only part of would
// overwrite complete published numbers, so such months are left out by default and the
// review explains why: months that have not ended, months with much less than is published,
// and stray months (a few late invoices for an old period) far from the file's main run.

export type MonthGuardReason = "open" | "thin" | "stray";

export interface MonthGuardEntry {
  month: string;
  reason: MonthGuardReason;
  /** Why the month looks partial, in Swedish (the review names the month beside it). */
  why: string;
  /** The month has a published value that publishing it would replace. */
  replaces: boolean;
}

/** What happens to a guarded month, following its "Ta med" box. */
export function guardConsequence(entry: MonthGuardEntry, included: boolean): string {
  if (included) return entry.replaces ? "Tas med och ersätter det publicerade värdet." : "Tas med.";
  return entry.replaces ? "Tas inte med (det publicerade värdet behålls)." : "Tas inte med.";
}

/** The guard's heading: what happens by default, without judging the months. */
export function guardSummary(count: number): string {
  return count === 1
    ? "En månad lämnas utanför om du inte väljer annat."
    : `${formatNumber(count)} månader lämnas utanför om du inte väljer annat.`;
}

/** A metric's current published total for a month, summed over the upload's companies. */
export interface PublishedMonthTotal {
  metricKey: string;
  month: string;
  value: number;
}

/** A month with less than this share of a published total looks partial. */
export const THIN_SHARE = 0.5;
/** A month outside the main run with less than this share of a typical month is a stray. */
export const STRAY_SHARE = 0.05;

type MonthValues = Map<string, Map<string, number>>;

function byMetricAndMonth(rows: readonly { metricKey: string; month: string; value: number }[]) {
  const out: MonthValues = new Map();
  for (const r of rows) {
    const months = out.get(r.metricKey) ?? new Map<string, number>();
    months.set(r.month, (months.get(r.month) ?? 0) + r.value);
    out.set(r.metricKey, months);
  }
  return out;
}

/** The month size that half of the total sits at or above: a typical month of the main run. */
function typicalSize(values: readonly number[]): number {
  const sizes = values.map(Math.abs).sort((a, b) => b - a);
  const half = sizes.reduce((s, v) => s + v, 0) / 2;
  let seen = 0;
  for (const v of sizes) {
    seen += v;
    if (seen >= half) return v;
  }
  return 0;
}

/** The longest run of consecutive months (the later one on a tie). */
function longestRun(months: readonly string[]): Set<string> {
  let best: string[] = [];
  let run: string[] = [];
  for (const m of [...months].sort()) {
    const prev = run[run.length - 1];
    run = prev !== undefined && addMonths(prev, 1) === m ? [...run, m] : [m];
    if (run.length >= best.length) best = run;
  }
  return new Set(best);
}

/**
 * Months to leave out of a publish by default, each with its reason (see above). Ledger
 * files (SIE) and participant or employment lists (an export date) are checked for open
 * months only: a month's result can rightly be small, and a list's months are all computed
 * from the whole list. `units` (metric key -> unit) formats the amounts in the notes.
 */
export function monthGuard(
  result: Pick<IngestResult, "slices" | "totals" | "facts" | "ledger" | "asOfDate">,
  published: readonly PublishedMonthTotal[],
  now: Date,
  units: Readonly<Record<string, Unit>> = {},
): MonthGuardEntry[] {
  const months = resultMonths(result);
  const current = currentMonth(now);
  const staged = byMetricAndMonth(result.totals);
  const before = byMetricAndMonth(published);
  // Amounts first: the note names the metric a reader recognises most easily.
  const metrics = [...staged.keys()].sort(
    (a, b) => Number(units[b] === "kr") - Number(units[a] === "kr") || (a < b ? -1 : 1),
  );
  const show = (key: string, value: number) => {
    const unit = units[key];
    return unit ? formatValue(value, unit) : formatNumber(value);
  };
  const rows = new Map<string, Set<number>>();
  for (const f of result.facts) {
    const set = rows.get(f.month) ?? new Set<number>();
    for (const r of f.sourceRows) set.add(r);
    rows.set(f.month, set);
  }
  const hasPublished = (month: string) =>
    [...before.values()].some((m) => (m.get(month) ?? 0) !== 0);

  // A month's size is its main metric (an amount when there is one): a count of distinct
  // participants stays sizeable for a month that holds a few late invoices.
  const main = metrics[0];
  const mainValues = main === undefined ? new Map<string, number>() : staged.get(main)!;
  const typical = typicalSize([...mainValues.values()]);
  const small = (month: string) =>
    typical > 0 && Math.abs(mainValues.get(month) ?? 0) < STRAY_SHARE * typical;
  const mainRun = longestRun(months.filter((m) => !small(m)));

  const out: MonthGuardEntry[] = [];
  const push = (month: string, reason: MonthGuardReason, why: string) =>
    out.push({ month, reason, why, replaces: hasPublished(month) });
  for (const month of months) {
    if (month >= current) {
      push(month, "open", "Månaden är inte slut, så siffrorna är ofullständiga.");
      continue;
    }
    if (result.ledger || result.asOfDate !== undefined) continue;
    const stagedOf = (k: string) => staged.get(k)?.get(month) ?? 0;
    const publishedOf = (k: string) => before.get(k)?.get(month) ?? 0;
    const thin = metrics.find(
      (k) => publishedOf(k) !== 0 && Math.abs(stagedOf(k)) < THIN_SHARE * Math.abs(publishedOf(k)),
    );
    if (thin !== undefined) {
      push(
        month,
        "thin",
        `${show(thin, stagedOf(thin))} mot ${show(thin, publishedOf(thin))} publicerat – filen verkar bara ha en del av månaden.`,
      );
      continue;
    }
    // Small months are never part of the main run, which only needs to exist.
    if (mainRun.size > 0 && small(month)) {
      const n = rows.get(month)?.size ?? 0;
      push(
        month,
        "stray",
        `${formatNumber(n)} ${n === 1 ? "rad" : "rader"}, ${show(main!, stagedOf(main!))} – enstaka rader utanför filens huvudperiod, till exempel sena fakturor för en äldre period.`,
      );
    }
  }
  return out;
}

/** Recompute the content hash after facts or ledger rows changed (same rules as ingest). */
export async function rehashResult(result: IngestResult): Promise<IngestResult> {
  const contentHash = result.ledger
    ? await sha256Hex(canonicalLedger(result.ledger.rows))
    : await factsContentHash(result.facts);
  return contentHash === result.contentHash ? result : { ...result, contentHash };
}

/** Exclude months and recompute the hash in one go. */
export async function excludeMonths(
  result: IngestResult,
  months: readonly string[],
): Promise<IngestResult> {
  if (months.length === 0) return result;
  return rehashResult(withoutMonths(result, months));
}

const EXPORT_LINE = /export|utskri|skapad|genererad|hämtad|uttag|printed|per\s/i;
const ISO_DATE = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;

/**
 * Export date suggestion for cases files: the latest valid date (not after
 * today) found in export/print lines, otherwise in any line or the file name,
 * otherwise today.
 */
export function suggestAsOfDate(texts: readonly string[], today: string): string {
  const found = (onlyExportLines: boolean): string | null => {
    let best: string | null = null;
    for (const text of texts) {
      if (onlyExportLines && !EXPORT_LINE.test(text)) continue;
      for (const m of text.matchAll(ISO_DATE)) {
        const r = parseDateSv(m[0]);
        if (!r.ok || !("date" in r) || r.date > today) continue;
        if (best === null || r.date > best) best = r.date;
      }
    }
    return best;
  };
  return found(true) ?? found(false) ?? today;
}

export interface MonthOption {
  value: string;
  label: string;
}

/**
 * Months for the period chip, newest first: `ahead` months after the current
 * month down to `back` months before it, plus any extra months (suggestions)
 * outside that range.
 */
export function monthOptions(
  now: Date,
  extra: readonly string[] = [],
  range: { back?: number; ahead?: number } = {},
): MonthOption[] {
  const current = currentMonth(now);
  const set = new Set<string>();
  for (let i = -(range.ahead ?? 12); i <= (range.back ?? 48); i++) set.add(addMonths(current, -i));
  for (const m of extra) if (isMonth(m)) set.add(m);
  return [...set]
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map((value) => ({ value, label: formatMonthShort(value) }));
}

/** "sep 2026", "jan–sep 2026", "nov 2025 – feb 2026"; the year is left out when `sameYear`. */
function formatRange(first: string, last: string, sameYear: boolean): string {
  const short = (m: string) => {
    const text = formatMonthShort(m);
    return sameYear ? (text.split(" ")[0] ?? text) : text;
  };
  if (first === last) return short(first);
  if (first.slice(0, 4) === last.slice(0, 4)) {
    return `${formatMonthShort(first).split(" ")[0]}–${short(last)}`;
  }
  return `${short(first)} – ${short(last)}`;
}

/** Gaps listed by name; more gap ranges than this are counted instead. */
const MAX_GAP_RANGES = 3;

/**
 * "sep 2026", "jan–sep 2026", "nov 2025 – feb 2026". Months missing inside the span are
 * named ("jan–okt 2026 (saknar apr)"): a month that silently drops out of a file would
 * otherwise read as a complete span.
 */
export function formatMonthSpan(months: readonly string[]): string {
  const sorted = [...new Set(months)].filter(isMonth).sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return "";
  const span = formatRange(first, last, false);
  const have = new Set(sorted);
  const gaps: [string, string][] = [];
  let missing = 0;
  for (let m = addMonths(first, 1); m < last; m = addMonths(m, 1)) {
    if (have.has(m)) continue;
    missing++;
    const open = gaps[gaps.length - 1];
    if (open && addMonths(open[1], 1) === m) open[1] = m;
    else gaps.push([m, m]);
  }
  if (gaps.length === 0) return span;
  if (gaps.length > MAX_GAP_RANGES) return `${span} (saknar ${formatNumber(missing)} månader)`;
  const sameYear = first.slice(0, 4) === last.slice(0, 4);
  return `${span} (saknar ${gaps.map(([a, b]) => formatRange(a, b, sameYear)).join(", ")})`;
}
