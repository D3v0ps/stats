import { describe, expect, it } from "vitest";
import type { FactDraft } from "@/lib/contracts";
import { CATALOG_METRICS } from "@/lib/contracts/catalog";
import {
  aliasTablesFromDictionary,
  askedCount,
  buildReviewRows,
  canAddValues,
  emptyDimensionRows,
  existingValues,
  factDimensions,
  flaggedCount,
  groupSkipped,
  mergeDictionaryEntry,
  publishSummaryText,
  resolveFacts,
  resultMetricKeys,
  scopeKostnadsstalle,
  splitIssues,
  templateMetricKeys,
  unknownValuesHint,
  withResolvedValues,
  type DictionaryEntry,
} from "./review";

const fact = (dims: Record<string, string>, extra: Partial<FactDraft> = {}): FactDraft => ({
  metricKey: "timmar",
  company: "MBAB",
  month: "2026-09",
  dims,
  value: 8,
  sourceRows: [2],
  ...extra,
});

const DICT: Record<string, DictionaryEntry> = {
  kund: {
    byNorm: { "acme ab": 1, postnord: 2, "postnord ab": 2 },
    policy: "ask",
    personal: false,
    labels: { 1: "Acme AB", 2: "PostNord AB", 3: "Gammal AB" },
  },
  konsult: {
    byNorm: { "1001": 10 },
    policy: "auto_create",
    personal: true,
    labels: { 10: "1001" },
  },
  kostnadsstalle: {
    byNorm: { "mbab:100": 20, "100 stockholm": 20 },
    policy: "auto_create",
    personal: false,
    labels: { 20: "100 Stockholm" },
  },
};

describe("dimension resolution", () => {
  it("lists the dimensions used", () => {
    expect(
      factDimensions([fact({ kund: "Acme AB", konsult: "1001" }), fact({ ort: "Märsta" })]),
    ).toEqual(["konsult", "kund", "ort"]);
  });

  it("scopes kostnadsställe codes per company", () => {
    expect(
      scopeKostnadsstalle([
        fact({ kostnadsstalle: "100" }),
        fact({ kostnadsstalle: "MBR:200" }, { company: "MBR" }),
      ]).map((f) => f.dims.kostnadsstalle),
    ).toEqual(["MBAB:100", "MBR:200"]);
  });

  it("resolves known labels and separates values to ask about from values to create", () => {
    const r = resolveFacts(
      [
        fact({ kund: "Acme AB", konsult: "1001", kostnadsstalle: "100" }),
        fact({ kund: "Nya Kunden", konsult: "2002" }),
      ],
      DICT,
      { kund: "Kund", konsult: "Konsult" },
    );
    expect(r.rows).toBeNull();
    expect(r.onlyAutoCreate).toBe(false);
    expect(r.unknown).toEqual([
      { dimension: "konsult", label: "Konsult", personal: true, ask: [], create: ["2002"] },
      { dimension: "kund", label: "Kund", personal: false, ask: ["Nya Kunden"], create: [] },
    ]);
    const ok = resolveFacts([fact({ kund: "postnord", kostnadsstalle: "100" })], DICT);
    expect(ok.rows?.[0]?.dims).toEqual({ kund: 2, kostnadsstalle: 20 });
  });

  it("adds new or aliased values to the dictionary", () => {
    const next = withResolvedValues(DICT, "kund", { "Nya Kunden": 7 });
    expect(next.kund?.byNorm["nya kunden"]).toBe(7);
    expect(next.kund?.labels[7]).toBe("Nya Kunden");
    expect(DICT.kund?.byNorm["nya kunden"]).toBeUndefined();
    const aliased = withResolvedValues(DICT, "kund", { Acme: 1 });
    expect(aliased.kund?.labels[1]).toBe("Acme AB");
    expect(resolveFacts([fact({ kund: "ACME" })], aliased).rows?.[0]?.dims).toEqual({ kund: 1 });
    expect(withResolvedValues({}, "ort", { Märsta: 3 }).ort).toMatchObject({
      policy: "ask",
      byNorm: { märsta: 3 },
    });
  });

  it("joins two views of an entry without dropping either's values", () => {
    const one = withResolvedValues(DICT, "kund", { "Nya Kunden": 7 }).kund!;
    const other = withResolvedValues(DICT, "kund", { "Andra Kunden": 8, Acme: 1 }).kund!;
    const merged = mergeDictionaryEntry(one, other);
    expect(merged.byNorm).toMatchObject({ "nya kunden": 7, "andra kunden": 8, acme: 1 });
    expect(merged.labels).toMatchObject({ 1: "Acme AB", 7: "Nya Kunden", 8: "Andra Kunden" });
    expect(merged.policy).toBe("ask");
    expect(mergeDictionaryEntry(undefined, one)).toBe(one);
  });

  it("counts the values the user is asked about, not the auto-created ones", () => {
    const res = resolveFacts(
      [fact({ kund: "Ny AB", konsult: "2002" }), fact({ kund: "Annan AB", konsult: "1001" })],
      DICT,
    );
    expect(res.unknown.map((g) => [g.dimension, g.ask.length, g.create.length])).toEqual([
      ["konsult", 0, 1],
      ["kund", 2, 0],
    ]);
    expect(askedCount(res)).toBe(2);
    expect(askedCount(resolveFacts([fact({ kund: "Acme AB" })], DICT))).toBe(0);
  });

  it("offers active values for 'Samma som…'", () => {
    expect(existingValues(DICT.kund)).toEqual([
      { id: 1, label: "Acme AB" },
      { id: 2, label: "PostNord AB" },
    ]);
    expect(existingValues(undefined)).toEqual([]);
  });

  it("builds lookup tables from the dictionary", () => {
    expect(aliasTablesFromDictionary({ kund: DICT.kund! })).toEqual({
      kund: { "acme ab": "Acme AB", postnord: "PostNord AB", "postnord ab": "PostNord AB" },
    });
  });

  it("counts empty dimension cells per dimension", () => {
    expect(
      emptyDimensionRows([
        fact({ kund: "(saknas)" }, { sourceRows: [2, 3] }),
        fact({ kund: "(saknas)", ort: "(saknas)" }, { sourceRows: [3, 4] }),
        fact({ kund: "Acme AB" }, { sourceRows: [5] }),
      ]),
    ).toEqual([
      { dimension: "kund", rows: 3 },
      { dimension: "ort", rows: 2 },
    ]);
  });
});

describe("templateMetricKeys", () => {
  it("lists mapped measures and row counters of a table template", () => {
    expect(
      templateMetricKeys({
        kind: "table",
        steps: [],
        columns: [
          {
            column: "timmar",
            type: "hours",
            usage: "measure",
            metricKey: "timmar",
            personal: false,
            keep: true,
          },
          {
            column: "kund",
            type: "text",
            usage: "dimension",
            dimensionKey: "kund",
            personal: false,
            keep: true,
          },
        ],
        counters: [{ metricKey: "pass", kind: "count_rows" }],
        period: { kind: "per_upload" },
        company: { kind: "fixed", company: "MBAB" },
        scenario: "utfall",
      }),
    ).toEqual(["timmar", "pass"]);
  });

  it("lists the chosen measures of a cases template and nothing for SIE", () => {
    expect(
      templateMetricKeys({
        kind: "cases",
        steps: [],
        columns: [],
        company: { kind: "per_upload" },
        cases: {
          startColumn: "start",
          resultMap: {},
          groupBy: [],
          metrics: { active: "aktiva_deltagare", started: "nya_deltagare" },
        },
      }),
    ).toEqual(["aktiva_deltagare", "nya_deltagare"]);
    expect(templateMetricKeys({ kind: "sie", objectDims: [1] })).toEqual([]);
  });
});

describe("canAddValues", () => {
  it("offers new values except for the fixed list of account groups", () => {
    expect(canAddValues("kund")).toBe(true);
    expect(canAddValues("verksamhet")).toBe(true);
    expect(canAddValues("kontogrupp")).toBe(false);
  });
});

describe("unknownValuesHint", () => {
  it("steers the sick report's workplaces to existing customers, and nothing else", () => {
    expect(unknownValuesHint("ip_franvaro", "kund")).toMatch(/^Arbetsställena i sjukrapporten/);
    expect(unknownValuesHint("ip_timmar", "kund")).toBeNull();
    expect(unknownValuesHint("ip_franvaro", "franvarotyp")).toBeNull();
  });
});

describe("buildReviewRows", () => {
  const metrics = CATALOG_METRICS.map((m) => ({
    key: m.key,
    name: m.name,
    unit: m.unit,
    decimals: m.decimals,
    higherIsBetter: m.higherIsBetter,
  }));
  const row = (metricKey: string, extra: Record<string, unknown> = {}) => ({
    metricKey,
    company: "MBAB" as const,
    month: "2026-09",
    staged: 100,
    current: null,
    previous: 80,
    changePct: null,
    deviationPct: 25,
    flagged: true,
    replacesCurrent: true,
    ...extra,
  });

  it("orders by catalog metric, company, month and labels the rows", () => {
    const rows = buildReviewRows(
      [
        row("pass", { month: "2026-08" }),
        row("timmar", { company: "MBR" }),
        row("timmar", { current: 90, changePct: 11.1 }),
        row("pass", { deviationPct: null, previous: null, flagged: false }),
      ],
      metrics,
    );
    expect(rows.map((r) => [r.metricKey, r.company, r.month])).toEqual([
      ["timmar", "MBAB", "2026-09"],
      ["timmar", "MBR", "2026-09"],
      ["pass", "MBAB", "2026-08"],
      ["pass", "MBAB", "2026-09"],
    ]);
    expect(rows[0]).toMatchObject({
      metricName: "Fakturerade timmar",
      unit: "h",
      companyLabel: "MB AB",
      monthLabel: "sep 2026",
      replacing: true,
      direction: "up",
    });
    expect(rows[1]?.replacing).toBe(false);
    expect(rows[3]?.direction).toBeNull();
    expect(flaggedCount(rows)).toBe(3);
  });

  it("leaves out metrics the file does not provide unless a published value would be replaced", () => {
    const rows = buildReviewRows(
      [
        row("fakturerat_ip"),
        row("lonekostnad", { staged: 0, previous: 0, deviationPct: null, flagged: false }),
        row("lonekostnad", {
          month: "2026-08",
          staged: 0,
          current: 500,
          previous: null,
          deviationPct: null,
          flagged: false,
        }),
      ],
      metrics,
      { produced: ["fakturerat_ip"] },
    );
    expect(rows.map((r) => [r.metricKey, r.month])).toEqual([
      ["fakturerat_ip", "2026-09"],
      ["lonekostnad", "2026-08"],
    ]);
    expect(rows[1]?.replacing).toBe(true);
  });

  it("does not call low-priority slices replacing", () => {
    const [r] = buildReviewRows([row("intakter", { current: 5, replacesCurrent: false })], metrics);
    expect(r?.replacing).toBe(false);
  });

  it("flags a ledger change only from 100 000 kr and never against the opposite sign", () => {
    const input = [
      row("resultat", { month: "2026-01", staged: 30_000, previous: 10_000, deviationPct: 200 }),
      row("resultat", { month: "2026-02", staged: 250_000, previous: 100_000, deviationPct: 150 }),
      row("resultat", {
        month: "2026-03",
        staged: -400_000,
        previous: 250_000,
        deviationPct: -260,
      }),
      row("intakter", {
        month: "2026-02",
        staged: 4e6,
        previous: 5e6,
        deviationPct: -20,
        flagged: false,
      }),
    ];
    const flagged = (rows: ReturnType<typeof buildReviewRows>) =>
      rows.filter((r) => r.flagged).map((r) => `${r.metricKey} ${r.month}`);
    expect(flagged(buildReviewRows(input, metrics, { ledger: true }))).toEqual([
      "resultat 2026-02",
    ]);
    // Other datasets keep the database's percentage rule.
    expect(flagged(buildReviewRows(input, metrics))).toEqual([
      "resultat 2026-01",
      "resultat 2026-02",
      "resultat 2026-03",
    ]);
  });
});

describe("parse report helpers", () => {
  it("groups skipped rows by reason with examples", () => {
    const groups = groupSkipped(
      [
        { sourceRow: 5, reason: "filtered", detail: "Steg 1: status är Makulerad" },
        { sourceRow: 9, reason: "sum_row" },
        { sourceRow: 7, reason: "filtered" },
        { sourceRow: 8, reason: "filtered" },
        { sourceRow: 10, reason: "filtered" },
      ],
      2,
    );
    expect(groups.map((g) => [g.label, g.count, g.examples.map((e) => e.sourceRow)])).toEqual([
      ["Bortfiltrerade rader", 4, [5, 7]],
      ["Summarader", 1, [9]],
    ]);
  });

  it("splits mapping problems from unreadable cells", () => {
    const issues = [
      {
        sourceRow: 0,
        column: "x",
        value: "",
        message: "Kolumnen saknar mått",
        severity: "error" as const,
      },
      {
        sourceRow: 4,
        column: "timmar",
        value: "abc",
        message: "Inte ett tal",
        severity: "error" as const,
      },
    ];
    expect(splitIssues(issues)).toEqual({ general: [issues[0]], cells: [issues[1]] });
  });

  it("lists the metrics of a result", () => {
    expect(
      resultMetricKeys({
        facts: [fact({}), fact({}, { metricKey: "pass" }), fact({})],
        totals: [{ metricKey: "timmar", company: "MBAB", month: "2026-09", value: 1 }],
      }),
    ).toEqual(["timmar", "pass"]);
  });
});

describe("publishSummaryText", () => {
  it("summarizes like the spec", () => {
    expect(
      publishSummaryText({
        metricCount: 3,
        months: ["2026-09"],
        companies: ["MBAB"],
        replacedPublishedAt: "2026-10-02T09:00:00Z",
        now: new Date("2026-10-12T10:00:00Z"),
      }),
    ).toBe("Publicerat: 3 mått, sep 2026, MB AB. Ersatte version från 2 okt.");
  });

  it("handles several months and companies and older replaced versions", () => {
    expect(
      publishSummaryText({
        metricCount: 1,
        months: ["2026-03", "2026-01", "2026-02"],
        companies: ["MBAB", "MBR"],
        replacedPublishedAt: "2025-12-30T09:00:00Z",
        now: new Date("2026-10-12T10:00:00Z"),
      }),
    ).toBe(
      "Publicerat: 1 mått, jan–mar 2026, MB AB och MB Restart. Ersatte version från 30 dec 2025.",
    );
    expect(publishSummaryText({ metricCount: 2, months: ["2026-09"], companies: ["MBR"] })).toBe(
      "Publicerat: 2 mått, sep 2026, MB Restart.",
    );
  });
});
