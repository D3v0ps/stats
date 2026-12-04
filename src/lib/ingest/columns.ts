// Column type inference and first-guess mappings for the mapping view.
// Personal columns default to removed; personnummer columns can never be kept.
import type { ColumnMapping, ColumnType, ColumnUsage } from "@/lib/contracts";
import {
  CATALOG_DATASETS,
  CATALOG_DIMENSIONS,
  CATALOG_METRICS,
  type CatalogMetric,
} from "@/lib/contracts/catalog";
import { normalizeHeader, normalizeValue } from "@/lib/core/normalize";
import { parseNumberSv } from "@/lib/core/num-sv";
import { columnContainsPersonnummer, detectPersonalColumn } from "@/lib/core/pnr";
import { looksDate } from "./cells";
import { columnValues, valueText, type WorkingTable } from "./working";

export interface InferredType {
  type: ColumnType;
  /** Share of non-empty samples that support the type, 0..1. */
  confidence: number;
}

const TYPE_THRESHOLD = 0.8;
const MAX_TYPE_SAMPLES = 1000;
const MAX_PERSONAL_SAMPLES = 500;
const LOW_CARDINALITY = 50;

const AMOUNT_HEADER =
  /belopp|summa|(?:^|[^\p{L}])(?:kr|sek)(?:$|[^\p{L}])|pris|lön|kostnad(?!sställe)|intäkt|fakturerat|arvode|ersättning|budget|omsättning|moms/u;
const HOURS_HEADER = /timmar|(?:^|[^\p{L}])(?:tim|h)(?:$|[^\p{L}])|hours/u;
const PERCENT_HEADER = /%|procent|andel|grad/u;

function isOk(text: string, kind: "number" | "amount" | "hours" | "percent"): boolean {
  const r = parseNumberSv(text, kind);
  return r.ok ? r.value !== null : r.ambiguous === true;
}

/**
 * Infer a column type from sample values (and optionally its header, which
 * refines plain numbers into amount/hours/percent). A type needs 80 % support;
 * otherwise the column is text.
 */
export function inferColumnType(samples: readonly unknown[], header?: string): InferredType {
  let date = 0;
  let num = 0;
  let amount = 0;
  let hours = 0;
  let percent = 0;
  let n = 0;
  for (const v of samples) {
    if (v === null || v === undefined) continue;
    if (typeof v === "number") {
      if (Number.isFinite(v)) num++;
      n++;
      continue;
    }
    const s = String(v).trim();
    if (s === "") continue;
    n++;
    if (typeof v === "boolean") continue;
    if (!/^\d+$/.test(s) && looksDate(s)) date++;
    else if (/%|procent/i.test(s) && isOk(s, "percent")) percent++;
    else if (/kr|sek|:-|,-/i.test(s) && isOk(s, "amount")) amount++;
    else if (/\d:\d\d|h\b|tim/i.test(s) && isOk(s, "hours")) hours++;
    else if (isOk(s, "number")) num++;
  }
  if (n === 0) return { type: "text", confidence: 0 };

  const round = (x: number) => Math.round(x * 100) / 100;
  if (date / n >= TYPE_THRESHOLD) return { type: "date", confidence: round(date / n) };
  const numeric = num + amount + hours + percent;
  if (numeric / n >= TYPE_THRESHOLD) {
    const confidence = round(numeric / n);
    if (percent > 0 && percent >= amount && percent >= hours)
      return { type: "percent", confidence };
    if (amount > 0 && amount >= hours) return { type: "amount", confidence };
    if (hours > 0) return { type: "hours", confidence };
    const h = header ? normalizeHeader(header) : "";
    if (PERCENT_HEADER.test(h)) return { type: "percent", confidence };
    if (AMOUNT_HEADER.test(h)) return { type: "amount", confidence };
    if (HOURS_HEADER.test(h)) return { type: "hours", confidence };
    return { type: "number", confidence };
  }
  return { type: "text", confidence: round(1 - Math.max(date, numeric) / n) };
}

// ---- Mapping suggestions ----------------------------------------------------

const ID_HEADER =
  /(?:^|[^\p{L}])(?:id|nr|nummer|kod|code|number)(?:$|[^\p{L}])|nummer$|nr\.?$|-id$|anställnings ?-?id|(?:^|[^\p{L}])gen(?:$|[^\p{L}])|referens/u;
/** Headers that name a quantity, so integers below them are measures even under a dimension word. */
const QUANTITY_HEADER = /antal|summa|totalt|(?:^|[^\p{L}])st(?:$|[^\p{L}])/u;

/** Header keywords per dimension, most specific first. */
const DIMENSION_RULES: { key: string; re: RegExp }[] = [
  { key: "ordertyp", re: /ordertyp|ersättningstyp|typ av order/u },
  { key: "kostnadsstalle", re: /kostnadsställe|(?:^|[^\p{L}])kst(?:$|[^\p{L}])|cost cent/u },
  { key: "kontogrupp", re: /kontogrupp|konto/u },
  { key: "franvarotyp", re: /frånvaro|orsak|absence/u },
  { key: "resultattyp", re: /resultat/u },
  { key: "konsult", re: /anställnings ?-?id|anst\.? ?nr|konsult|anställd|medarbetare|employee/u },
  { key: "uppdrag", re: /uppdrag|assignment|projekt/u },
  { key: "kund", re: /kund|customer|client/u },
  { key: "verksamhet", re: /verksamhet|tjänst|program/u },
  { key: "underleverantor", re: /underleverantör|underlev/u },
  { key: "niva", re: /^niv[åa]$/u },
  {
    key: "ort",
    re: /(?:^|[^\p{L}])(?:ort|stad|kommun|city)(?:$|[^\p{L}])|leveransområde|arbetsort/u,
  },
];

const CASE_RULES: { usage: ColumnUsage; re: RegExp; dateOnly?: boolean }[] = [
  { usage: "case_result_date", re: /resultatdatum|datum för resultat/u, dateOnly: true },
  { usage: "case_interrupt", re: /avbrott/u },
  { usage: "case_result", re: /resultat|utfall/u },
  { usage: "case_start", re: /start|från|påbörjad|inskriv|anställd from/u, dateOnly: true },
  { usage: "case_end", re: /slut|till|avslut|utskriv|tom$/u, dateOnly: true },
  {
    usage: "case_key",
    re: /(?:^|[^\p{L}])(?:gen|id|referens|ärende)|anställnings ?-?id|deltagar ?-?id|gen-?nummer/u,
  },
];

const UNIT_FOR_TYPE: Partial<Record<ColumnType, CatalogMetric["unit"][]>> = {
  amount: ["kr"],
  hours: ["h"],
  number: ["st", "h"],
  percent: ["pct"],
};

/** Headers of the monthly files that name a metric in other words (per dataset). */
const METRIC_SYNONYMS: Record<string, { re: RegExp; metricKey: string }[]> = {
  ip_fakturering: [
    { re: /^(?:inkomst|intäkt|intäkter|fakturerat)$/u, metricKey: "fakturerat_ip" },
    { re: /(?:^|[^\p{L}])lön(?:$|[^\p{L}])/u, metricKey: "lonekostnad" },
    { re: /^kostnad$/u, metricKey: "konsultkostnad" },
  ],
  ip_franvaro: [{ re: /^frånvarotimmar$/u, metricKey: "sjuktimmar" }],
};
const SYNONYM_SCORE = 10;

/** A plain amount header ("Belopp", "Fakturerat belopp (exkl. moms)"): the dataset's only kr metric. */
const GENERIC_AMOUNT_HEADER =
  /^(?:belopp|summa|ersättning|amount|fakturerat belopp)(?:$|[^\p{L}])/u;
const GENERIC_AMOUNT_SCORE = 0.75;

/** VAT and amounts including it are never a revenue (or any other) measure. */
const VAT_HEADER = /moms|(?:^|[^\p{L}])vat(?:$|[^\p{L}])/u;
const EXCL_VAT = /exkl|excl/u;

/** Figures the app computes itself (faktor, tb1, tb_marginal): summing a file's copy would be wrong. */
const DERIVED_HEADER = /^(?:faktor|tb ?\d?|täckningsbidrag(?: ?\d)?)(?: ?\(?%\)?)?$/u;

/** Period headers in order of preference; start, end and due dates never are the period. */
const PERIOD_HEADERS: RegExp[] = [
  /^(?:period|år\/månad|år-månad|månad|datum)$/u,
  /period|månad/u,
  /datum|date/u,
];
const NOT_PERIOD_HEADER = /första|start|slut|förfallo|född|birth/u;

/** Absence words: such a column only feeds an absence metric, and an absence metric only it. */
const ABSENCE = /frånvaro|sjuk/u;

/** "Frånvarotimmar" shares a word with "timmar", and "timmar" with "sjuktimmar": never a match. */
function absenceFits(header: string, metric: { key: string; name: string }): boolean {
  return ABSENCE.test(header) === ABSENCE.test(`${metric.name} ${metric.key}`);
}

/** Header and metric (name or key) share a word, or one word contains the other. */
function sharedWords(header: string, metric: { key: string; name: string }): number {
  const metricTokens = [...tokens(metric.name), ...tokens(metric.key)];
  return tokens(header).filter((h) => metricTokens.some((t) => t.includes(h) || h.includes(t)))
    .length;
}

function suggestDimension(header: string, datasetKey?: string): string | undefined {
  const dims = datasetKey
    ? CATALOG_DATASETS.find((d) => d.key === datasetKey)?.dimensions
    : undefined;
  return DIMENSION_RULES.find((r) => r.re.test(header) && (!dims || dims.includes(r.key)))?.key;
}

function tokens(s: string): string[] {
  return normalizeValue(s.replace(/_/g, " "))
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 3);
}

/**
 * The dataset metric a numeric column most likely feeds, with a score: a synonym, else shared
 * words in header and metric name (the unit only breaks ties; it never decides alone), else a
 * plain amount header when the dataset has a single kr metric.
 */
function suggestMetric(
  header: string,
  type: ColumnType,
  datasetKey?: string,
): { key: string; score: number } | undefined {
  if (!datasetKey) return undefined;
  if (VAT_HEADER.test(header) && !EXCL_VAT.test(header)) return undefined;
  const candidates = CATALOG_METRICS.filter((m) => m.datasetKey === datasetKey && m.kind === "sum");
  const synonym = METRIC_SYNONYMS[datasetKey]?.find((s) => s.re.test(header));
  if (synonym && candidates.some((m) => m.key === synonym.metricKey)) {
    return { key: synonym.metricKey, score: SYNONYM_SCORE };
  }
  const units = UNIT_FOR_TYPE[type] ?? [];
  let best: { key: string; score: number } | undefined;
  for (const m of candidates) {
    if (!absenceFits(header, m)) continue;
    const score = sharedWords(header, m) + (units.includes(m.unit) ? 0.5 : -1);
    if (score > 0 && (!best || score > best.score)) best = { key: m.key, score };
  }
  if (best && best.score >= 1) return best;
  const money = candidates.filter((m) => m.unit === "kr");
  if (type === "amount" && money.length === 1 && GENERIC_AMOUNT_HEADER.test(header)) {
    return { key: money[0]!.key, score: GENERIC_AMOUNT_SCORE + (EXCL_VAT.test(header) ? 0.1 : 0) };
  }
  return undefined;
}

/**
 * The dataset's metrics a header names in words: a synonym, a shared word, or a plain amount
 * header for the only kr metric. The column's type plays no part, so a metric picked through
 * this never rests on the unit alone.
 */
export function metricsNamedBy(header: string, datasetKey: string): string[] {
  const h = normalizeHeader(header);
  if (VAT_HEADER.test(h) && !EXCL_VAT.test(h)) return [];
  const candidates = CATALOG_METRICS.filter((m) => m.datasetKey === datasetKey && m.kind === "sum");
  const out = new Set<string>();
  const synonym = METRIC_SYNONYMS[datasetKey]?.find((s) => s.re.test(h));
  if (synonym) out.add(synonym.metricKey);
  for (const m of candidates) if (absenceFits(h, m) && sharedWords(h, m) > 0) out.add(m.key);
  const money = candidates.filter((m) => m.unit === "kr");
  if (money.length === 1 && GENERIC_AMOUNT_HEADER.test(h)) out.add(money[0]!.key);
  return [...out];
}

function periodRank(header: string): number {
  if (NOT_PERIOD_HEADER.test(header)) return -1;
  const i = PERIOD_HEADERS.findIndex((re) => re.test(header));
  return i < 0 ? 0 : PERIOD_HEADERS.length - i;
}

function looksLikeCompanyColumn(header: string, values: string[]): boolean {
  if (!/bolag|företag|company/u.test(header)) return false;
  const known = values.filter((v) =>
    /^(?:mbab|mbr|mb ab|mb restart|miljonbemanning(?: restart)? ab)$/u.test(normalizeValue(v)),
  );
  return values.length > 0 && known.length / values.length >= 0.8;
}

export interface SuggestOptions {
  datasetKey?: string;
}

/**
 * First-guess column mappings. Personal columns are removed by default
 * (personal:true, keep:false); personnummer columns are always removed.
 * Numbers -> measure, the best-named date -> period, low-cardinality text ->
 * dimension, high-cardinality free text -> ignore. Cases datasets get
 * start/end/avbrott/resultat usages from header keywords. With a dataset, each
 * metric and dimension goes to one column only, and a number no metric of the
 * dataset fits is left out (asking for one would only block saving).
 */
export function suggestMappings(table: WorkingTable, opts: SuggestOptions = {}): ColumnMapping[] {
  const datasetKind = opts.datasetKey
    ? CATALOG_DATASETS.find((d) => d.key === opts.datasetKey)?.kind
    : undefined;
  const usedCaseUsages = new Set<ColumnUsage>();
  const headers = new Map<string, string>();
  const metricScores = new Map<string, number>();

  const first = table.columns.map((column): ColumnMapping => {
    const header = normalizeHeader(table.headers?.[column] ?? column);
    headers.set(column, header);
    const values = columnValues(table, column);
    const texts = values.map(valueText);
    const base = { column, personal: false, keep: true };

    const personal = detectPersonalColumn(header, texts.slice(0, MAX_PERSONAL_SAMPLES));
    if (personal.kind === "pnr" || columnContainsPersonnummer(values)) {
      return { ...base, type: "text", usage: "ignore", personal: true, keep: false };
    }
    const inferred = inferColumnType(values.slice(0, MAX_TYPE_SAMPLES), header);
    if (personal.kind) {
      return { ...base, type: inferred.type, usage: "ignore", personal: true, keep: false };
    }

    if (datasetKind === "cases") {
      const rule = CASE_RULES.find(
        (r) =>
          r.re.test(header) &&
          !usedCaseUsages.has(r.usage) &&
          (!r.dateOnly || inferred.type === "date"),
      );
      if (rule) {
        usedCaseUsages.add(rule.usage);
        const type: ColumnType = rule.dateOnly
          ? "date"
          : rule.usage === "case_key"
            ? "text"
            : inferred.type;
        return { ...base, type, usage: rule.usage };
      }
    }

    const idLike = ID_HEADER.test(header);
    const dimensionKey = suggestDimension(header, opts.datasetKey);
    // Plain integers under a dimension word are codes (kostnadsställe 100, konto 3010), not amounts.
    const codes =
      dimensionKey !== undefined &&
      inferred.type !== "text" &&
      inferred.type !== "date" &&
      !QUANTITY_HEADER.test(header) &&
      values.every((v) =>
        typeof v === "number" ? Number.isInteger(v) : /^\d+$/.test(valueText(v)),
      );
    if (inferred.type === "date" && !idLike) {
      // The best-named date column becomes the period below.
      const candidate = datasetKind !== "cases" && periodRank(header) >= 0;
      return { ...base, type: "date", usage: candidate ? "period" : "ignore" };
    }
    if (DERIVED_HEADER.test(header)) return { ...base, type: inferred.type, usage: "ignore" };
    if (inferred.type !== "text" && inferred.type !== "date" && !idLike && !codes) {
      const metric = suggestMetric(header, inferred.type, opts.datasetKey);
      if (metric) metricScores.set(column, metric.score);
      if (!metric && opts.datasetKey) return { ...base, type: inferred.type, usage: "ignore" };
      return {
        ...base,
        type: inferred.type,
        usage: "measure",
        ...(metric ? { metricKey: metric.key } : {}),
      };
    }
    if (looksLikeCompanyColumn(header, texts)) return { ...base, type: "text", usage: "company" };

    const distinct = new Set(texts.map((t) => normalizeValue(t))).size;
    const lowCardinality =
      distinct <= LOW_CARDINALITY || distinct / Math.max(1, texts.length) <= 0.5;
    if (idLike || dimensionKey || lowCardinality) {
      // With a known dataset a column that fits none of its dimensions (kön, ärendenummer)
      // has nothing to group on; asking for a grouping would only block saving.
      if (!dimensionKey && opts.datasetKey) return { ...base, type: "text", usage: "ignore" };
      return {
        ...base,
        type: "text",
        usage: "dimension",
        ...(dimensionKey ? { dimensionKey } : {}),
      };
    }
    return { ...base, type: "text", usage: "ignore" };
  });

  const header = (m: ColumnMapping) => headers.get(m.column) ?? m.column;
  const periods = first.filter((m) => m.usage === "period");
  const period = periods.reduce<ColumnMapping | undefined>(
    (best, m) => (!best || periodRank(header(m)) > periodRank(header(best)) ? m : best),
    undefined,
  );
  const metricWinner = new Map<string, ColumnMapping>();
  for (const m of first) {
    if (!m.metricKey) continue;
    const prev = metricWinner.get(m.metricKey);
    const score = metricScores.get(m.column) ?? 0;
    if (!prev || score > (metricScores.get(prev.column) ?? 0)) metricWinner.set(m.metricKey, m);
  }
  const dimensionWinner = new Map<string, ColumnMapping>();
  for (const m of first) {
    if (m.usage !== "dimension" || !m.dimensionKey) continue;
    const prev = dimensionWinner.get(m.dimensionKey);
    if (!prev) dimensionWinner.set(m.dimensionKey, m);
    else if (
      preferForDimension(m.dimensionKey, ID_HEADER.test(header(m)), ID_HEADER.test(header(prev)))
    )
      dimensionWinner.set(m.dimensionKey, m);
  }
  // A column that loses its metric or dimension keeps only its type and personal flags.
  const plain = (m: ColumnMapping, usage: ColumnUsage): ColumnMapping => ({
    column: m.column,
    type: m.type,
    usage,
    personal: m.personal,
    keep: m.keep,
  });
  return first.map((m): ColumnMapping => {
    if (m.usage === "period" && m !== period) return { ...m, usage: "ignore" };
    if (m.metricKey && metricWinner.get(m.metricKey) !== m) {
      return plain(m, opts.datasetKey ? "ignore" : "measure");
    }
    if (m.dimensionKey && dimensionWinner.get(m.dimensionKey) !== m) return plain(m, "ignore");
    return m;
  });
}

/**
 * Whether a column should feed the dimension instead of the one holding it (same dimension
 * twice, as in Intelliplan's "X_Id" + "X" or Fortnox's "Kundnr" + "Kund"): the label for
 * ordinary dimensions, the id for personal ones (konsult), so names are never stored.
 * Otherwise the first column keeps it.
 */
function preferForDimension(dimensionKey: string, isId: boolean, currentIsId: boolean): boolean {
  if (isId === currentIsId) return false;
  const personal = CATALOG_DIMENSIONS.find((d) => d.key === dimensionKey)?.personal ?? false;
  return isId === personal;
}

/**
 * True when a column must stay removed: its header says personnummer or its
 * values hold them (columnContainsPersonnummer). The UI disables the "keep" toggle for these.
 */
export function isLockedRemoved(mapping: ColumnMapping, samples: readonly unknown[]): boolean {
  const texts = samples
    .map((v) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : ""))
    .filter((s) => s !== "");
  if (detectPersonalColumn(mapping.column, texts).kind === "pnr") return true;
  return columnContainsPersonnummer(samples);
}
