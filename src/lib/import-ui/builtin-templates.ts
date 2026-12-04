// The import templates the app ships with: one per export of the monthly file pack, so the
// first upload of the sick-leave report, the Bemanning reconciliation and Workbuster's invoices
// runs without a mapping (the SIE file needs none). Migration 0014 seeds exactly these rows
// with these ids (supabase/tests/builtin-templates.test.ts); after that they are ordinary
// templates that can be edited into a new version or deleted.
//
// Configs are written out with every default, as TemplateConfigSchema returns them, so a
// seeded row reads back equal to this list. Columns that hold names or the coach's id are
// removed in the browser (keep: false) instead of dropped by a step: a drop step fails on a
// file that lacks the column.
import type { ColumnMapping, ColumnType, ColumnUsage, ImportTemplate } from "@/lib/contracts";

export type BuiltinTemplate = ImportTemplate & { id: string };

function column(
  name: string,
  type: ColumnType,
  usage: ColumnUsage,
  key: Pick<ColumnMapping, "metricKey" | "dimensionKey"> = {},
): ColumnMapping {
  return { column: name, type, usage, ...key, personal: false, keep: true };
}

/** A column that never leaves the browser: names, and ids that point at a person. */
function removed(name: string, personal: boolean): ColumnMapping {
  return { column: name, type: "text", usage: "ignore", personal, keep: false };
}

/**
 * Intelliplan's sick-leave report (sheet ReportData). Only sickness counts: reasons that start
 * with "Sjuk" are kept, as Sjuk LO, Sjuk UNI or Sjuk övrigt, and any other reason is left out.
 * Rows with 0 hours (a cancelled day) are not a sick shift. No sheet hint: every Intelliplan
 * ReportData export would otherwise look like a changed version of this one.
 */
const SJUKFRANVARO: BuiltinTemplate = {
  id: "00000000-0000-4000-8000-000000000101",
  datasetKey: "ip_franvaro",
  name: "Intelliplan – sjukfrånvaro (ReportData)",
  headerSignature: [
    "leveransansvarig_id",
    "leveransansvarig",
    "frånvaroorsak_id",
    "frånvaroorsak",
    "arbetsställe (kund)_id",
    "arbetsställe (kund)",
    "konsult_id",
    "konsult",
    "datum",
    "frånvarotimmar",
  ],
  version: 1,
  config: {
    kind: "table",
    steps: [
      {
        op: "classify",
        column: "frånvaroorsak",
        into: "sjuktyp",
        rules: [
          { operator: "starts_with", value: "sjuk lo", label: "Sjuk LO" },
          { operator: "starts_with", value: "sjuk uni", label: "Sjuk UNI" },
          { operator: "starts_with", value: "sjuk", label: "Sjuk övrigt" },
        ],
        otherwise: "empty",
        caseSensitive: false,
      },
      { op: "filter", column: "sjuktyp", operator: "empty", caseSensitive: false },
      {
        op: "filter",
        column: "frånvarotimmar",
        operator: "equals",
        value: "0",
        caseSensitive: false,
      },
    ],
    columns: [
      removed("leveransansvarig_id", false),
      removed("leveransansvarig", true),
      column("frånvaroorsak_id", "text", "ignore"),
      column("frånvaroorsak", "text", "ignore"),
      column("sjuktyp", "text", "dimension", { dimensionKey: "franvarotyp" }),
      column("arbetsställe (kund)_id", "text", "ignore"),
      column("arbetsställe (kund)", "text", "dimension", { dimensionKey: "kund" }),
      column("konsult_id", "text", "dimension", { dimensionKey: "konsult" }),
      removed("konsult", true),
      column("datum", "date", "period"),
      column("frånvarotimmar", "hours", "measure", { metricKey: "sjuktimmar" }),
    ],
    counters: [{ kind: "count_rows", metricKey: "sjukpass" }],
    period: { kind: "column", column: "datum" },
    company: { kind: "fixed", company: "MBAB" },
    scenario: "utfall",
  },
};

/**
 * The Bemanning monthly reconciliation (one sheet per year, stacked month blocks). Its hours
 * and its invoicing feed two datasets, so one sheet has two templates with the same headers.
 * No sheet hint: the newest year sheet is the default sheet.
 */
const MANADSAVSTAMNING_HEADERS = [
  "kund",
  "år/månad",
  "timmar",
  "inkomst",
  "lön",
  "kostnad",
  "tb 1",
  "tb 1 (%)",
  "faktor",
];

const MANADSAVSTAMNING_TIMMAR: BuiltinTemplate = {
  id: "00000000-0000-4000-8000-000000000102",
  datasetKey: "ip_timmar",
  name: "Bemanning – månadsavstämning (timmar)",
  headerSignature: MANADSAVSTAMNING_HEADERS,
  version: 1,
  config: {
    kind: "table",
    steps: [{ op: "constant", column: "verksamhet", value: "Bemanning" }],
    columns: [
      column("kund", "text", "dimension", { dimensionKey: "kund" }),
      column("år/månad", "date", "period"),
      column("timmar", "hours", "measure", { metricKey: "timmar" }),
      column("inkomst", "amount", "ignore"),
      column("lön", "amount", "ignore"),
      column("kostnad", "amount", "ignore"),
      column("tb 1", "amount", "ignore"),
      column("tb 1 (%)", "percent", "ignore"),
      column("faktor", "number", "ignore"),
      column("verksamhet", "text", "dimension", { dimensionKey: "verksamhet" }),
    ],
    counters: [],
    period: { kind: "column", column: "år/månad" },
    company: { kind: "fixed", company: "MBAB" },
    scenario: "utfall",
  },
};

/**
 * Inkomst is what was invoiced, Lön the wages and Kostnad the full cost of the consultants
 * (wages with employer contributions), so Faktor = Inkomst ÷ Lön matches the file's own.
 * TB 1, TB % and Faktor are left to the app's formulas.
 */
const MANADSAVSTAMNING_FAKTURERING: BuiltinTemplate = {
  id: "00000000-0000-4000-8000-000000000103",
  datasetKey: "ip_fakturering",
  name: "Bemanning – månadsavstämning (fakturerat, lön, kostnad)",
  headerSignature: MANADSAVSTAMNING_HEADERS,
  version: 1,
  config: {
    kind: "table",
    steps: [],
    columns: [
      column("kund", "text", "dimension", { dimensionKey: "kund" }),
      column("år/månad", "date", "period"),
      column("timmar", "hours", "ignore"),
      column("inkomst", "amount", "measure", { metricKey: "fakturerat_ip" }),
      column("lön", "amount", "measure", { metricKey: "lonekostnad" }),
      column("kostnad", "amount", "measure", { metricKey: "konsultkostnad" }),
      column("tb 1", "amount", "ignore"),
      column("tb 1 (%)", "percent", "ignore"),
      column("faktor", "number", "ignore"),
    ],
    counters: [],
    period: { kind: "column", column: "år/månad" },
    company: { kind: "fixed", company: "MBAB" },
    scenario: "utfall",
  },
};

/**
 * Workbuster's invoice export (sheet Fakturor). Amounts are booked to the month the service
 * started (Period "2026-01-01 - 2026-01-31"), not the invoice month. Projekt names the
 * programme and level in free text: ROM2 (with ROM2 INHOUSE), KVL and the result payments of
 * "Miljonbemanning <ort> Nivå X" (KROM); anything else keeps its name and is asked about.
 * Genomförandereferens identifies the participant and is only counted, in the browser.
 */
const WORKBUSTER_FAKTUROR: BuiltinTemplate = {
  id: "00000000-0000-4000-8000-000000000104",
  datasetKey: "wb_ordrar",
  name: "Workbuster – fakturor",
  headerSignature: [
    "genomförandereferens",
    "fakturanummer",
    "ordernummer",
    "period",
    "fakturadatum",
    "förfallodatum",
    "fakturerat belopp (exkl. moms)",
    "fakturerat belopp (inkl. moms)",
    "varav moms",
    "betalningsstatus",
    "deltagandegrad",
    "projekt",
    "ansvarig coach",
    "avsändare",
    "mottagare",
    "underleverantör",
  ],
  sheetHint: "Fakturor",
  version: 1,
  config: {
    kind: "table",
    steps: [
      {
        op: "split",
        column: "period",
        mode: "delimiter",
        delimiter: " - ",
        into: ["periodstart", "periodslut"],
      },
      {
        op: "classify",
        column: "projekt",
        into: "verksamhet",
        rules: [
          { operator: "contains", value: "rom2", label: "ROM2" },
          { operator: "starts_with", value: "kvl", label: "KVL" },
          { operator: "starts_with", value: "miljonbemanning", label: "KROM" },
        ],
        otherwise: "keep",
        caseSensitive: false,
      },
      {
        op: "classify",
        column: "projekt",
        into: "nivå",
        rules: [
          { operator: "contains", value: "nivå a", label: "A" },
          { operator: "contains", value: "nivå b", label: "B" },
          { operator: "contains", value: "nivå c", label: "C" },
        ],
        otherwise: "empty",
        caseSensitive: false,
      },
    ],
    columns: [
      column("genomförandereferens", "text", "case_key"),
      removed("fakturanummer", false),
      removed("ordernummer", true),
      column("periodstart", "date", "period"),
      column("periodslut", "date", "ignore"),
      column("fakturadatum", "date", "ignore"),
      column("förfallodatum", "date", "ignore"),
      column("fakturerat belopp (exkl. moms)", "amount", "measure", { metricKey: "af_intakt" }),
      column("fakturerat belopp (inkl. moms)", "amount", "ignore"),
      column("varav moms", "amount", "ignore"),
      column("betalningsstatus", "text", "ignore"),
      column("deltagandegrad", "number", "ignore"),
      column("projekt", "text", "ignore"),
      column("nivå", "text", "dimension", { dimensionKey: "niva" }),
      column("verksamhet", "text", "dimension", { dimensionKey: "verksamhet" }),
      removed("ansvarig coach", true),
      column("avsändare", "text", "company"),
      column("mottagare", "text", "ignore"),
      column("underleverantör", "text", "dimension", { dimensionKey: "underleverantor" }),
    ],
    counters: [
      {
        kind: "count_distinct",
        metricKey: "fakturerade_deltagare",
        column: "genomförandereferens",
        positiveOf: "af_intakt",
      },
    ],
    period: { kind: "column", column: "periodstart" },
    company: { kind: "column", column: "avsändare", mapping: {} },
    scenario: "utfall",
  },
};

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  SJUKFRANVARO,
  MANADSAVSTAMNING_TIMMAR,
  MANADSAVSTAMNING_FAKTURERING,
  WORKBUSTER_FAKTUROR,
];
