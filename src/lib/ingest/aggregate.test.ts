import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  TableTemplateConfigSchema,
  type TableTemplateConfig,
  type UploadChoices,
} from "@/lib/contracts";
import {
  PersonalDataError,
  aggregateTable,
  applyBudgetSign,
  resolveAccountGroupKey,
  roundSum,
} from "./aggregate";
import { applySteps } from "./pipeline";
import type { CellValue, WorkingTable } from "./working";

function table(columns: string[], rows: CellValue[][]): WorkingTable {
  return {
    columns,
    rows: rows.map((r, i) => ({
      sourceRow: i + 2,
      values: Object.fromEntries(columns.map((c, j) => [c, r[j] ?? null])),
    })),
  };
}

type ConfigInput = z.input<typeof TableTemplateConfigSchema>;

const config = (c: Partial<ConfigInput> & Pick<ConfigInput, "columns">): TableTemplateConfig =>
  TableTemplateConfigSchema.parse({
    kind: "table",
    period: { kind: "column", column: "datum" },
    company: { kind: "fixed", company: "MBAB" },
    ...c,
  });

const base = config({
  columns: [
    { column: "kund", type: "text", usage: "dimension", dimensionKey: "kund" },
    { column: "datum", type: "date", usage: "period" },
    { column: "timmar", type: "hours", usage: "measure", metricKey: "timmar" },
    { column: "kommentar", type: "text", usage: "ignore" },
  ],
  counters: [{ metricKey: "pass", kind: "count_rows" }],
});
const noChoices: UploadChoices = {};

describe("aggregateTable – grouping", () => {
  const t = table(
    ["kund", "datum", "timmar", "kommentar"],
    [
      ["Acme", "2026-09-01", 8, "x"],
      ["Acme", "2026-09-02", "7,5", "y"],
      ["Beta", "2026-09-02", "4 h", null],
      ["Acme", "2026-10-01", 8, null],
      [null, "2026-09-03", 2, null],
    ],
  );
  const r = aggregateTable(t, base, noChoices);

  it("sums per metric, company, month and dimensions with source rows", () => {
    expect(r.facts.filter((f) => f.metricKey === "timmar")).toEqual([
      {
        metricKey: "timmar",
        company: "MBAB",
        month: "2026-09",
        dims: { kund: "(saknas)" },
        value: 2,
        sourceRows: [6],
      },
      {
        metricKey: "timmar",
        company: "MBAB",
        month: "2026-09",
        dims: { kund: "Acme" },
        value: 15.5,
        sourceRows: [2, 3],
      },
      {
        metricKey: "timmar",
        company: "MBAB",
        month: "2026-09",
        dims: { kund: "Beta" },
        value: 4,
        sourceRows: [4],
      },
      {
        metricKey: "timmar",
        company: "MBAB",
        month: "2026-10",
        dims: { kund: "Acme" },
        value: 8,
        sourceRows: [5],
      },
    ]);
    expect(r.issues).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.rowsUsed).toBe(5);
  });

  it("counts rows for counters", () => {
    const pass = r.facts.filter((f) => f.metricKey === "pass");
    expect(pass.map((f) => [f.month, f.dims.kund, f.value])).toEqual([
      ["2026-09", "(saknas)", 1],
      ["2026-09", "Acme", 2],
      ["2026-09", "Beta", 1],
      ["2026-10", "Acme", 1],
    ]);
  });

  it("never puts ignored columns into facts", () => {
    expect(JSON.stringify(r.facts)).not.toMatch(/kommentar|"x"/);
  });

  it("counts used source rows once when steps (unpivot) produced several rows per source row", () => {
    const wide = applySteps(
      table(
        ["kund", "datum", "jan", "feb"],
        [
          ["Acme", "2026-09-01", 1, 2],
          ["Beta", "2026-09-01", 3, null],
        ],
      ),
      [{ op: "unpivot", columns: ["jan", "feb"], nameColumn: "typ", valueColumn: "timmar" }],
      { aliases: {} },
    ).table;
    const u = aggregateTable(wide, base, noChoices);
    expect(wide.rows).toHaveLength(3);
    expect(u.rowsUsed).toBe(2);
    const noPeriod = aggregateTable(
      { ...wide, rows: wide.rows.map((r) => ({ ...r, values: { ...r.values, datum: null } })) },
      base,
      noChoices,
    );
    expect(noPeriod.skipped).toEqual([
      { sourceRow: 2, reason: "unparseable", detail: "Datum/period saknas" },
      { sourceRow: 3, reason: "unparseable", detail: "Datum/period saknas" },
    ]);
    expect(u.facts.find((f) => f.metricKey === "timmar" && f.dims.kund === "Acme")).toMatchObject({
      value: 3,
      sourceRows: [2],
    });
  });
});

describe("aggregateTable – parsing measures", () => {
  it("reports unparseable cells as errors and excludes only that cell", () => {
    const cfg = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "timmar", type: "hours", usage: "measure", metricKey: "timmar" },
        { column: "belopp", type: "amount", usage: "measure", metricKey: "fakturerat_ip" },
      ],
    });
    const r = aggregateTable(
      table(
        ["datum", "timmar", "belopp"],
        [
          ["2026-09-01", "abc", "1 200 kr"],
          ["2026-09-02", 8, "#VÄRDEFEL!"],
          ["2026-09-03", "-", true],
        ],
      ),
      cfg,
      noChoices,
    );
    expect(r.facts.map((f) => [f.metricKey, f.value, f.sourceRows])).toEqual([
      ["fakturerat_ip", 1200, [2]],
      ["timmar", 8, [3]],
    ]);
    expect(r.issues.map((i) => [i.sourceRow, i.column, i.severity])).toEqual([
      [2, "timmar", "error"],
      [3, "belopp", "error"],
      [4, "belopp", "error"],
    ]);
    expect(r.rowsUsed).toBe(2);
  });

  it("flags ambiguous numbers instead of guessing, unless the column decides", () => {
    const cfg = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "n", type: "number", usage: "measure", metricKey: "pass" },
      ],
    });
    const ambiguous = aggregateTable(
      table(["datum", "n"], [["2026-09-01", "1.234"]]),
      cfg,
      noChoices,
    );
    expect(ambiguous.facts).toEqual([]);
    expect(ambiguous.issues[0]!.message).toMatch(/Tvetydigt/);
    const decided = aggregateTable(
      table(
        ["datum", "n"],
        [
          ["2026-09-01", "1.234"],
          ["2026-09-01", "0,5"],
        ],
      ),
      cfg,
      noChoices,
    );
    expect(decided.facts[0]!.value).toBe(1234.5);
  });

  it("rounds away float noise in sums", () => {
    const cfg = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "n", type: "number", usage: "measure", metricKey: "pass" },
      ],
    });
    const r = aggregateTable(
      table(
        ["datum", "n"],
        [
          ["2026-09-01", 0.1],
          ["2026-09-01", 0.2],
        ],
      ),
      cfg,
      noChoices,
    );
    expect(r.facts[0]!.value).toBe(0.3);
    expect(roundSum(-0)).toBe(0);
    expect(Object.is(roundSum(-0), 0)).toBe(true);
  });
});

describe("aggregateTable – period and company", () => {
  const measureOnly = [
    { column: "v", type: "number" as const, usage: "measure" as const, metricKey: "pass" },
  ];

  it("reads months from dates, month strings and YYYYMM numbers", () => {
    const cfg = config({
      columns: [...measureOnly, { column: "datum", type: "date", usage: "period" }],
    });
    const r = aggregateTable(
      table(
        ["datum", "v"],
        [
          ["2026-09-30", 1],
          ["2026-09", 1],
          ["sep 2026", 1],
          [202609, 1],
          ["30/9 2026", 1],
        ],
      ),
      cfg,
      noChoices,
    );
    expect(r.facts).toEqual([
      {
        metricKey: "pass",
        company: "MBAB",
        month: "2026-09",
        dims: {},
        value: 5,
        sourceRows: [2, 3, 4, 5, 6],
      },
    ]);
  });

  it("skips rows without a valid period", () => {
    const cfg = config({
      columns: [...measureOnly, { column: "datum", type: "date", usage: "period" }],
    });
    const r = aggregateTable(
      table(
        ["datum", "v"],
        [
          [null, 1],
          ["2026-02-30", 1],
          ["2026-09-01", 1],
        ],
      ),
      cfg,
      noChoices,
    );
    expect(r.skipped).toEqual([
      { sourceRow: 2, reason: "unparseable", detail: "Datum/period saknas" },
      { sourceRow: 3, reason: "unparseable", detail: 'Ogiltigt datum "2026-02-30"' },
    ]);
    expect(r.facts).toHaveLength(1);
  });

  it("uses the chosen month for per-upload periods", () => {
    const cfg = config({ columns: measureOnly, period: { kind: "per_upload" } });
    expect(aggregateTable(table(["v"], [[3]]), cfg, { month: "2026-09" }).facts[0]!.month).toBe(
      "2026-09",
    );
    const missing = aggregateTable(table(["v"], [[3], [4]]), cfg, {});
    expect(missing.facts).toEqual([]);
    expect(missing.issues[0]!.message).toMatch(/Månad är inte vald/);
    expect(missing.skipped).toHaveLength(2);
  });

  it("maps a company column and skips unknown companies", () => {
    const cfg = config({
      columns: measureOnly,
      period: { kind: "per_upload" },
      company: { kind: "column", column: "bolag", mapping: { "MB AB": "MBAB", Restart: "MBR" } },
    });
    const r = aggregateTable(
      table(
        ["bolag", "v"],
        [
          ["mb ab", 1],
          ["RESTART", 2],
          ["MBR", 3],
          ["Miljonbemanning AB", 4],
          ["Okänt AB", 5],
          [null, 6],
        ],
      ),
      cfg,
      { month: "2026-09" },
    );
    expect(r.facts.map((f) => [f.company, f.value])).toEqual([
      ["MBAB", 5],
      ["MBR", 5],
    ]);
    expect(r.skipped.map((s) => [s.sourceRow, s.detail])).toEqual([
      [6, 'Okänt bolag "Okänt AB"'],
      [7, "Bolag saknas"],
    ]);
    expect(r.lost).toEqual([
      { detail: "Bolag saknas", rows: 1 },
      { detail: 'Okänt bolag "Okänt AB"', rows: 1 },
    ]);
  });

  it("counts skipped rows that carried numbers per reason, not empty or zero rows", () => {
    const cfg = config({
      columns: [...measureOnly, { column: "datum", type: "date", usage: "period" }],
    });
    const r = aggregateTable(
      table(
        ["datum", "v"],
        [
          ["2026 -- 4", "1 200,50"],
          ["2026 -- 4", 3],
          ["2026 -- 4", 0],
          [null, null],
          ["Summa", " "],
          [null, 7],
          ["2026-09-01", 1],
        ],
      ),
      cfg,
      noChoices,
    );
    expect(r.lost).toEqual([
      { detail: 'Ogiltigt datum "2026 -- 4"', rows: 2 },
      { detail: "Datum/period saknas", rows: 1 },
    ]);
  });

  it("uses the chosen company for per-upload companies", () => {
    const cfg = config({
      columns: measureOnly,
      period: { kind: "per_upload" },
      company: { kind: "per_upload" },
    });
    expect(
      aggregateTable(table(["v"], [[1]]), cfg, { month: "2026-09", company: "MBR" }).facts[0]!
        .company,
    ).toBe("MBR");
    expect(
      aggregateTable(table(["v"], [[1]]), cfg, { month: "2026-09" }).issues[0]!.message,
    ).toMatch(/Bolag är inte valt/);
  });
});

describe("aggregateTable – budget sign", () => {
  const SIGNS: Record<string, 1 | -1> = {
    intakter: -1,
    personal: 1,
    kostnader: 1,
    finansiella: -1,
  };
  const NAMES = {
    intakter: "Intäkter",
    personal: "Personalkostnader",
    finansiella: "Finansiella poster",
  };
  const budget = (budgetSign?: "result" | "positive" | "ledger") =>
    config({
      columns: [
        { column: "post", type: "text", usage: "dimension", dimensionKey: "kontogrupp" },
        { column: "datum", type: "date", usage: "period" },
        { column: "belopp", type: "amount", usage: "measure", metricKey: "budget_belopp" },
      ],
      scenario: "budget",
      ...(budgetSign ? { budgetSign } : {}),
    });
  const values = (r: ReturnType<typeof aggregateTable>) =>
    Object.fromEntries(r.facts.map((f) => [f.dims.kontogrupp, f.value]));

  it("negates a result budget (revenue +, costs −) into SIE sign", () => {
    const t = table(
      ["post", "datum", "belopp"],
      [
        ["intakter", "2026-01", "1 000"],
        ["personal", "2026-01", "-400"],
        ["finansiella", "2026-01", "-20"],
      ],
    );
    const r = aggregateTable(t, budget("result"), noChoices);
    expect(values(r)).toEqual({ intakter: -1000, personal: 400, finansiella: 20 });
    expect(r.issues).toEqual([]);
  });

  it("multiplies an all-positive budget by the account group's sign, by key or name", () => {
    const t = table(
      ["post", "datum", "belopp"],
      [
        ["Intäkter", "2026-01", 1000],
        ["PERSONAL", "2026-01", 400],
        ["  finansiella  poster ", "2026-01", 20],
      ],
    );
    const r = aggregateTable(t, budget("positive"), noChoices, {
      accountGroupSigns: SIGNS,
      accountGroupNames: NAMES,
    });
    expect(values(r)).toEqual({
      Intäkter: -1000,
      PERSONAL: 400,
      // valueText trims the cell; the inner double space is matched by normalizeValue.
      "finansiella  poster": -20,
    });
    expect(r.issues).toEqual([]);
    expect(r.rowsUsed).toBe(3);
  });

  it("leaves ledger-sign budgets (and templates without the setting) alone", () => {
    const t = table(["post", "datum", "belopp"], [["intakter", "2026-01", -1000]]);
    expect(values(aggregateTable(t, budget("ledger"), noChoices))).toEqual({ intakter: -1000 });
    expect(values(aggregateTable(t, budget(), noChoices))).toEqual({ intakter: -1000 });
  });

  it("drops amounts of unknown account groups with an error instead of guessing a sign", () => {
    const t = table(
      ["post", "datum", "belopp"],
      [
        ["intakter", "2026-01", 1000],
        ["Övrigt", "2026-01", 5],
        ["Övrigt", "2026-02", 6],
      ],
    );
    const r = aggregateTable(t, budget("positive"), noChoices, { accountGroupSigns: SIGNS });
    expect(values(r)).toEqual({ intakter: -1000 });
    expect(r.issues).toEqual([
      expect.objectContaining({ sourceRow: 3, column: "post", value: "Övrigt", severity: "error" }),
    ]);
    expect(r.rowsUsed).toBe(1);
  });

  it("refuses an all-positive budget without account group signs or a kontogrupp column", () => {
    const t = table(["post", "datum", "belopp"], [["intakter", "2026-01", 1000]]);
    const noSigns = aggregateTable(t, budget("positive"), noChoices);
    expect(noSigns.facts).toEqual([]);
    expect(noSigns.issues[0]?.message).toMatch(/tecken saknas/);

    const noGroup = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "belopp", type: "amount", usage: "measure", metricKey: "budget_belopp" },
      ],
      budgetSign: "positive",
    });
    const r = aggregateTable(table(["datum", "belopp"], [["2026-01", 1000]]), noGroup, noChoices, {
      accountGroupSigns: SIGNS,
    });
    expect(r.facts).toEqual([]);
    expect(r.issues[0]?.message).toMatch(/kolumn för kontogrupp/);
  });

  it("only touches budget_belopp", () => {
    const facts = [
      {
        metricKey: "timmar",
        company: "MBAB" as const,
        month: "2026-01",
        dims: {},
        value: 8,
        sourceRows: [2],
      },
    ];
    expect(applyBudgetSign(facts, "result").facts).toEqual(facts);
    expect(applyBudgetSign(facts, "positive").facts).toEqual(facts);
  });

  it("resolves account group labels by key or name, case-insensitively", () => {
    expect(resolveAccountGroupKey("INTAKTER", SIGNS)).toBe("intakter");
    expect(resolveAccountGroupKey("intäkter", SIGNS, NAMES)).toBe("intakter");
    expect(resolveAccountGroupKey("Intäkter", SIGNS)).toBeNull();
    expect(resolveAccountGroupKey("okänd", SIGNS, NAMES)).toBeNull();
  });
});

describe("aggregateTable – validation and personal data", () => {
  it("reports missing columns, measures without metric and duplicate dimensions", () => {
    const cfg = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "saknas", type: "number", usage: "measure", metricKey: "pass" },
        { column: "v", type: "number", usage: "measure" },
        { column: "a", type: "text", usage: "dimension", dimensionKey: "kund" },
        { column: "b", type: "text", usage: "dimension", dimensionKey: "kund" },
        { column: "c", type: "text", usage: "dimension" },
      ],
    });
    const r = aggregateTable(
      table(["datum", "v", "a", "b", "c"], [["2026-09-01", 1, "x", "y", "z"]]),
      cfg,
      noChoices,
    );
    expect(r.issues.map((i) => i.column)).toEqual(["saknas", "v", "b", "c"]);
    expect(r.facts).toEqual([]);
  });

  it("throws PersonalDataError when a kept dimension or measure holds personnummer", () => {
    const cfg = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "id", type: "text", usage: "dimension", dimensionKey: "konsult" },
        { column: "v", type: "number", usage: "measure", metricKey: "pass" },
      ],
    });
    const withPnr = table(
      ["datum", "id", "v"],
      [
        ["2026-09-01", "1001", 1],
        ["2026-09-01", "121212-1212", 1],
      ],
    );
    expect(() => aggregateTable(withPnr, cfg, noChoices)).toThrow(PersonalDataError);
    try {
      aggregateTable(withPnr, cfg, noChoices);
    } catch (e) {
      expect((e as PersonalDataError).column).toBe("id");
    }
    const numericPnr = table(["datum", "id", "v"], [["2026-09-01", "1001", 1212121212]]);
    expect(() => aggregateTable(numericPnr, cfg, noChoices)).toThrow(PersonalDataError);
    // Born 2000–2009 and stored as numbers by Excel: the leading zero is gone.
    const zeroLost = table(
      ["datum", "id", "v"],
      [
        ["2026-09-01", 501019806, 1],
        ["2026-09-01", 712249804, 1],
      ],
    );
    expect(() => aggregateTable(zeroLost, cfg, noChoices)).toThrow(PersonalDataError);
  });

  it("ignores personnummer in removed columns", () => {
    const cfg = config({
      columns: [
        { column: "datum", type: "date", usage: "period" },
        { column: "pnr", type: "text", usage: "ignore", personal: true, keep: false },
        { column: "id", type: "text", usage: "dimension", dimensionKey: "konsult", keep: false },
        { column: "v", type: "number", usage: "measure", metricKey: "pass" },
      ],
    });
    const r = aggregateTable(
      table(["datum", "pnr", "id", "v"], [["2026-09-01", "121212-1212", "121212-1212", 1]]),
      cfg,
      noChoices,
    );
    expect(r.facts).toEqual([
      { metricKey: "pass", company: "MBAB", month: "2026-09", dims: {}, value: 1, sourceRows: [2] },
    ]);
    expect(JSON.stringify(r)).not.toContain("121212");
  });
});

describe("aggregateTable – distinct counter", () => {
  // Synthetic invoice rows: ref = participant reference (9 digits), amount = invoiced kr.
  const COLS = ["ref", "projekt", "datum", "belopp", "bolag"];
  const ORDERS: CellValue[][] = [
    ["900000001", "ROM2", "2026-01-05", 1000, "MB AB"],
    ["900000001", "ROM2", "2026-01-20", 500, "MB AB"], // same id twice in a group
    ["900000002", "ROM2", "2026-01-05", 800, "MB AB"],
    ["900000002", "ROM2", "2026-01-25", -800, "MB AB"], // credited to nothing
    ["900000003", "ROM2", "2026-01-05", 300, "MB AB"], // in two groups: KVL has more
    ["900000003", "KVL", "2026-01-06", 900, "MB AB"],
    ["900000004", "KVL", "2026-01-07", 0, "MB AB"], // zero only
    [" 900000005 ", "KVL", "2026-02-01", 400, "MB AB"],
    [null, "KVL", "2026-02-02", 100, "MB AB"], // no id
    ["900000001", "ROM2", "2026-02-03", 200, "MB AB"],
    ["900000006", "ROM2", "2026-02-03", 50, "MBR"],
  ];
  const DISTINCT = {
    metricKey: "fakturerade_deltagare",
    kind: "count_distinct" as const,
    column: "ref",
    positiveOf: "af_intakt",
  };
  const cfg = (counter: Record<string, unknown> = DISTINCT, extra: ConfigInput["columns"] = []) =>
    config({
      columns: [
        { column: "ref", type: "text", usage: "case_key" },
        { column: "projekt", type: "text", usage: "dimension", dimensionKey: "verksamhet" },
        { column: "datum", type: "date", usage: "period" },
        { column: "belopp", type: "amount", usage: "measure", metricKey: "af_intakt" },
        ...extra,
      ],
      counters: [counter] as ConfigInput["counters"],
      company: { kind: "column", column: "bolag", mapping: {} },
    });
  const counts = (r: ReturnType<typeof aggregateTable>) =>
    r.facts
      .filter((f) => f.metricKey === "fakturerade_deltagare")
      .map((f) => [f.company, f.month, f.dims.verksamhet, f.value]);

  it("counts ids with a net amount above zero, each once, in its largest group", () => {
    const r = aggregateTable(table(COLS, ORDERS), cfg(), noChoices);
    expect(counts(r)).toEqual([
      // Jan: 001 (ROM2), 003 (KVL, its larger amount); 002 credited to 0 and 004 at 0 are not counted.
      ["MBAB", "2026-01", "KVL", 1],
      ["MBAB", "2026-01", "ROM2", 1],
      // Feb: 005 (trimmed) in KVL; the row without id only makes the group exist.
      ["MBAB", "2026-02", "KVL", 1],
      ["MBAB", "2026-02", "ROM2", 1],
      ["MBR", "2026-02", "ROM2", 1],
    ]);
    expect(r.issues).toEqual([
      {
        sourceRow: 0,
        column: "ref",
        value: "",
        message: '1 rader saknar värde i "ref" och räknas inte som unika.',
        severity: "warning",
      },
    ]);
    // The amounts are summed as usual next to the count.
    expect(
      r.facts
        .filter((f) => f.metricKey === "af_intakt" && f.month === "2026-01")
        .map((f) => [f.dims.verksamhet, f.value]),
    ).toEqual([
      ["KVL", 900],
      ["ROM2", 1800],
    ]);
  });

  it("makes the groups add up to the month's distinct count", () => {
    const r = aggregateTable(table(COLS, ORDERS), cfg(), noChoices);
    const jan = r.facts.filter(
      (f) => f.metricKey === "fakturerade_deltagare" && f.month === "2026-01",
    );
    expect(jan.reduce((s, f) => s + f.value, 0)).toBe(2);
  });

  it("emits a zero for a group whose ids were all credited", () => {
    const r = aggregateTable(
      table(COLS, [
        ["900000002", "ROM2", "2026-03-05", 800, "MB AB"],
        ["900000002", "ROM2", "2026-03-25", -800, "MB AB"],
      ]),
      cfg(),
      noChoices,
    );
    expect(counts(r)).toEqual([["MBAB", "2026-03", "ROM2", 0]]);
  });

  it("gives a tie to the group the id appeared in first", () => {
    const r = aggregateTable(
      table(COLS, [
        ["900000007", "KVL", "2026-04-01", 100, "MB AB"],
        ["900000007", "ROM2", "2026-04-02", 100, "MB AB"],
      ]),
      cfg(),
      noChoices,
    );
    expect(counts(r)).toEqual([
      ["MBAB", "2026-04", "KVL", 1],
      ["MBAB", "2026-04", "ROM2", 0],
    ]);
  });

  it("counts every id with a row when no amount is required", () => {
    const r = aggregateTable(
      table(COLS, ORDERS),
      cfg({ metricKey: "fakturerade_deltagare", kind: "count_distinct", column: "ref" }),
      noChoices,
    );
    // Jan: 001 ROM2 (2 rows), 002 ROM2 (2 rows), 003 tie 1-1 -> ROM2 (first), 004 KVL.
    expect(counts(r).filter(([, m]) => m === "2026-01")).toEqual([
      ["MBAB", "2026-01", "KVL", 1],
      ["MBAB", "2026-01", "ROM2", 3],
    ]);
  });

  it("never lets an id reach a fact, an issue or a skipped row", () => {
    const cfgAsDimension = cfg(DISTINCT, [
      { column: "ref", type: "text", usage: "dimension", dimensionKey: "ort" },
    ]);
    for (const c of [cfg(), cfgAsDimension]) {
      const r = aggregateTable(table(COLS, ORDERS), c, noChoices);
      const text = JSON.stringify(r);
      for (const id of ["90000000", "900000001", "900000005"]) expect(text).not.toContain(id);
      for (const f of r.facts) expect(Object.keys(f.dims)).toEqual(["verksamhet"]);
    }
    const r = aggregateTable(table(COLS, ORDERS), cfgAsDimension, noChoices);
    expect(r.issues.map((i) => i.message)).toContain(
      'Kolumnen "ref" räknas som id och kan inte grupperas på.',
    );
  });

  it("reports a missing id column or an amount that is not read, and counts nothing", () => {
    const missing = aggregateTable(
      table(COLS, ORDERS),
      cfg({ ...DISTINCT, column: "saknas" }),
      noChoices,
    );
    expect(missing.issues.map((i) => i.message)).toEqual([
      'Id-kolumnen "saknas" som ska räknas finns inte.',
    ]);
    expect(counts(missing)).toEqual([]);
    const notRead = aggregateTable(
      table(COLS, ORDERS),
      cfg({ ...DISTINCT, positiveOf: "timmar" }),
      noChoices,
    );
    expect(notRead.issues.map((i) => i.message)).toEqual([
      'Måttet "timmar" som ska vara över noll läses inte in.',
    ]);
    expect(counts(notRead)).toEqual([]);
  });

  it("property: per month the groups sum to the distinct ids with a positive net", () => {
    const rowArb = fc.record({
      ref: fc.constantFrom("900000011", "900000012", "900000013", "900000014", ""),
      projekt: fc.constantFrom("ROM2", "KVL", "KROM"),
      datum: fc.constantFrom("2026-05-02", "2026-05-20", "2026-06-01"),
      belopp: fc.integer({ min: -500, max: 500 }),
    });
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 30 }), (rows) => {
        const t = table(
          COLS,
          rows.map((x) => [x.ref, x.projekt, x.datum, x.belopp, "MB AB"]),
        );
        const r = aggregateTable(t, cfg(), noChoices);
        for (const month of ["2026-05", "2026-06"]) {
          const net = new Map<string, number>();
          for (const x of rows) {
            if (x.ref === "" || !x.datum.startsWith(month)) continue;
            net.set(x.ref, (net.get(x.ref) ?? 0) + x.belopp);
          }
          const expected = [...net.values()].filter((v) => v > 0).length;
          const got = r.facts
            .filter((f) => f.metricKey === "fakturerade_deltagare" && f.month === month)
            .reduce((s, f) => s + f.value, 0);
          expect(got).toBe(expected);
        }
      }),
    );
  });
});

describe("aggregateTable – property: facts preserve sums over any dimension subset", () => {
  const KUND = ["Acme", "Beta", "Gamma", ""];
  const ORT = ["Malmö", "Lund"];
  const MONTHS = ["2026-08-15", "2026-09-01", "2026-09-30"];
  const rowArb = fc.record({
    kund: fc.constantFrom(...KUND),
    ort: fc.constantFrom(...ORT),
    datum: fc.constantFrom(...MONTHS),
    timmar: fc.integer({ min: -50, max: 500 }),
  });
  const cfg = config({
    columns: [
      { column: "kund", type: "text", usage: "dimension", dimensionKey: "kund" },
      { column: "ort", type: "text", usage: "dimension", dimensionKey: "ort" },
      { column: "datum", type: "date", usage: "period" },
      { column: "timmar", type: "hours", usage: "measure", metricKey: "timmar" },
    ],
  });
  const filterArb = fc.record(
    {
      kund: fc.constantFrom(...KUND),
      ort: fc.constantFrom(...ORT),
      month: fc.constantFrom("2026-08", "2026-09"),
    },
    { requiredKeys: [] },
  );

  it("Σ facts matching a filter = Σ raw rows matching it", () => {
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 40 }), filterArb, (rows, filter) => {
        const t = table(
          ["kund", "ort", "datum", "timmar"],
          rows.map((r) => [r.kund || null, r.ort, r.datum, String(r.timmar).replace(".", ",")]),
        );
        const { facts, issues } = aggregateTable(t, cfg, noChoices);
        expect(issues).toEqual([]);
        const label = (k: string) => k || "(saknas)";
        const rawSum = rows
          .filter(
            (r) =>
              (filter.kund === undefined || label(r.kund) === label(filter.kund)) &&
              (filter.ort === undefined || r.ort === filter.ort) &&
              (filter.month === undefined || r.datum.startsWith(filter.month)),
          )
          .reduce((s, r) => s + r.timmar, 0);
        const factSum = facts
          .filter(
            (f) =>
              (filter.kund === undefined || f.dims.kund === label(filter.kund)) &&
              (filter.ort === undefined || f.dims.ort === filter.ort) &&
              (filter.month === undefined || f.month === filter.month),
          )
          .reduce((s, f) => s + f.value, 0);
        expect(factSum).toBe(rawSum);
        // Every fact carries every mapped dimension and a positive source row list.
        for (const f of facts) {
          expect(Object.keys(f.dims).sort()).toEqual(["kund", "ort"]);
          expect(f.sourceRows.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("is independent of row order (same facts apart from source rows)", () => {
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 30 }), (rows) => {
        const mk = (rs: typeof rows) =>
          aggregateTable(
            table(
              ["kund", "ort", "datum", "timmar"],
              rs.map((r) => [r.kund || null, r.ort, r.datum, r.timmar]),
            ),
            cfg,
            noChoices,
          ).facts.map((f) => ({ ...f, sourceRows: [] }));
        expect(mk([...rows].reverse())).toEqual(mk(rows));
      }),
      { numRuns: 200 },
    );
  });
});
