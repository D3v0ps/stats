import { describe, expect, it } from "vitest";
import type { IngestResult } from "@/lib/contracts";
import { factsContentHash } from "@/lib/ingest/run";
import {
  excludeMonths,
  formatMonthSpan,
  guardConsequence,
  guardSummary,
  monthGuard,
  monthOptions,
  monthsAfterExport,
  openMonths,
  suggestAsOfDate,
  todayInStockholm,
  withoutMonths,
} from "./months";

const NOW = new Date("2026-10-12T10:00:00Z");

function result(months: string[], extra: Partial<IngestResult> = {}): IngestResult {
  return {
    engineVersion: 1,
    datasetKey: "ip_timmar",
    scenario: "utfall",
    file: { name: "f.xlsx", sha256: "a".repeat(64), size: 1 },
    contentHash: "b".repeat(64),
    companies: ["MBAB", "MBR"],
    slices: months.flatMap((month) => [
      { company: "MBAB" as const, month },
      ...(month === "2026-10" ? [{ company: "MBR" as const, month }] : []),
    ]),
    facts: months.map((month) => ({
      metricKey: "timmar",
      company: "MBAB",
      month,
      dims: {},
      value: 1,
      sourceRows: [2],
    })),
    report: { rowsRead: 1, rowsUsed: 1, skipped: [], issues: [], warnings: [] },
    totals: months.map((month) => ({ metricKey: "timmar", company: "MBAB", month, value: 1 })),
    ...extra,
  };
}

describe("open months and months after export", () => {
  it("lists the current month and later (Europe/Stockholm)", () => {
    expect(openMonths(result(["2026-08", "2026-09", "2026-10", "2026-11"]), NOW)).toEqual([
      "2026-10",
      "2026-11",
    ]);
    // 23:30 UTC on Sep 30 is already October in Stockholm.
    expect(openMonths(result(["2026-09", "2026-10"]), new Date("2026-09-30T23:30:00Z"))).toEqual([
      "2026-10",
    ]);
  });

  it("finds months after the export date", () => {
    const r = result(["2026-08", "2026-09", "2026-10"], { asOfDate: "2026-09-05" });
    expect(monthsAfterExport(r)).toEqual(["2026-10"]);
    expect(monthsAfterExport(result(["2026-10"]))).toEqual([]);
  });
});

describe("withoutMonths / excludeMonths", () => {
  it("drops facts, slices, totals and ledger rows of the months and recomputes companies", () => {
    const r = result(["2026-09", "2026-10"], {
      ledger: {
        rows: [
          {
            company: "MBAB",
            month: "2026-09",
            account: 3010,
            dimNo: null,
            objectCode: null,
            amount: -1,
            yearOffset: 0,
            source: "psaldo",
          },
          {
            company: "MBAB",
            month: "2026-10",
            account: 3010,
            dimNo: null,
            objectCode: null,
            amount: -2,
            yearOffset: 0,
            source: "psaldo",
          },
        ],
        accounts: [],
        objects: [],
        checks: {} as never,
      },
    });
    const out = withoutMonths(r, ["2026-10"]);
    expect(out.slices).toEqual([{ company: "MBAB", month: "2026-09" }]);
    expect(out.facts.map((f) => f.month)).toEqual(["2026-09"]);
    expect(out.totals.map((f) => f.month)).toEqual(["2026-09"]);
    expect(out.ledger?.rows.map((x) => x.month)).toEqual(["2026-09"]);
    expect(out.companies).toEqual(["MBAB"]);
    expect(withoutMonths(r, [])).toBe(r);
  });

  it("recomputes the content hash of the remaining facts", async () => {
    const r = result(["2026-09", "2026-10"]);
    const out = await excludeMonths(r, ["2026-10"]);
    expect(out.contentHash).toBe(await factsContentHash(out.facts));
    expect(out.contentHash).not.toBe(r.contentHash);
  });
});

describe("suggestAsOfDate", () => {
  it("prefers dates on export lines, never after today", () => {
    expect(
      suggestAsOfDate(
        ["Period 2026-01-01 – 2026-09-30", "Exporterad 2026-10-01 08:12", "Giltig 2027-01-01"],
        "2026-10-12",
      ),
    ).toBe("2026-10-01");
  });

  it("falls back to any date, then today", () => {
    expect(suggestAsOfDate(["deltagare_2026-09-30.xlsx"], "2026-10-12")).toBe("2026-09-30");
    expect(suggestAsOfDate(["Deltagarlista"], "2026-10-12")).toBe("2026-10-12");
    expect(suggestAsOfDate(["Exporterad 2026-02-30"], "2026-10-12")).toBe("2026-10-12");
  });
});

describe("month options and spans", () => {
  it("lists months newest first including suggestions outside the range", () => {
    const opts = monthOptions(NOW, ["2019-05"], { back: 2, ahead: 1 });
    expect(opts.map((o) => o.value)).toEqual([
      "2026-11",
      "2026-10",
      "2026-09",
      "2026-08",
      "2019-05",
    ]);
    expect(opts[2]).toEqual({ value: "2026-09", label: "sep 2026" });
  });

  it("formats spans", () => {
    expect(formatMonthSpan(["2026-09"])).toBe("sep 2026");
    expect(formatMonthSpan(["2026-01", "2026-02", "2026-03"])).toBe("jan–mar 2026");
    expect(formatMonthSpan(["2025-11", "2025-12", "2026-01", "2026-02"])).toBe(
      "nov 2025 – feb 2026",
    );
    expect(formatMonthSpan([])).toBe("");
  });

  it("names the months missing inside a span", () => {
    const janToOct = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];
    const withoutApril = janToOct.filter((m) => m !== "04").map((m) => `2026-${m}`);
    expect(formatMonthSpan(withoutApril)).toBe("jan–okt 2026 (saknar apr)");
    expect(formatMonthSpan(["2026-09", "2026-01", "2026-05"])).toBe(
      "jan–sep 2026 (saknar feb–apr, jun–aug)",
    );
    expect(formatMonthSpan(["2025-11", "2026-02"])).toBe(
      "nov 2025 – feb 2026 (saknar dec 2025 – jan 2026)",
    );
    expect(formatMonthSpan(["2025-10", "2025-12", "2026-02"])).toBe(
      "okt 2025 – feb 2026 (saknar nov 2025, jan 2026)",
    );
    // Scattered late months are counted, not listed.
    expect(formatMonthSpan(["2023-11", "2024-06", "2025-03", "2026-01", "2026-03"])).toBe(
      "nov 2023 – mar 2026 (saknar 24 månader)",
    );
  });

  it("gives today's date in Stockholm", () => {
    expect(todayInStockholm(new Date("2026-09-30T23:30:00Z"))).toBe("2026-10-01");
  });
});

describe("monthGuard", () => {
  // An invoice export by service month: Jan–Sep 2026 are whole months, plus a few late
  // invoices for old periods and the first rows of a month that has not ended (synthetic).
  const amounts: Record<string, [number, number]> = {
    "2023-11": [3120, 2],
    "2025-12": [800, 1],
    "2026-01": [100_000, 40],
    "2026-02": [120_000, 42],
    "2026-03": [90_000, 38],
    "2026-04": [110_000, 41],
    "2026-05": [95_000, 39],
    "2026-06": [105_000, 40],
    "2026-07": [60_000, 30],
    "2026-08": [100_000, 40],
    "2026-09": [115_000, 44],
    "2026-10": [4_000, 3],
  };
  let row = 2;
  const facts = Object.entries(amounts).flatMap(([month, [value, rows]]) => {
    const sourceRows = Array.from({ length: rows }, () => row++);
    return [
      { metricKey: "af_intakt", company: "MBAB" as const, month, dims: {}, value, sourceRows },
      {
        metricKey: "fakturerade_deltagare",
        company: "MBAB" as const,
        month,
        dims: {},
        value: rows,
        sourceRows,
      },
    ];
  });
  const months = Object.keys(amounts);
  const invoices = result(months, {
    datasetKey: "wb_ordrar",
    companies: ["MBAB"],
    slices: months.map((month) => ({ company: "MBAB" as const, month })),
    facts,
    totals: facts.map(({ metricKey, company, month, value }) => ({
      metricKey,
      company,
      month,
      value,
    })),
  });
  const units = { af_intakt: "kr", fakturerade_deltagare: "st" } as const;

  it("leaves out stray months and months that have not ended, with the reason", () => {
    expect(monthGuard(invoices, [], NOW, units)).toEqual([
      {
        month: "2023-11",
        reason: "stray",
        why: "2 rader, 3\u00a0120\u00a0kr – enstaka rader utanför filens huvudperiod, till exempel sena fakturor för en äldre period.",
        replaces: false,
      },
      {
        month: "2025-12",
        reason: "stray",
        why: "1 rad, 800\u00a0kr – enstaka rader utanför filens huvudperiod, till exempel sena fakturor för en äldre period.",
        replaces: false,
      },
      {
        month: "2026-10",
        reason: "open",
        why: "Månaden är inte slut, så siffrorna är ofullständiga.",
        replaces: false,
      },
    ]);
    // A month inside the main run is kept even when it is a weaker one (July).
    expect(monthGuard(invoices, [], NOW).map((g) => g.month)).not.toContain("2026-07");
  });

  it("leaves out a month with much less than is published, and says the published one stays", () => {
    const published = [
      { metricKey: "af_intakt", month: "2026-02", value: 300_000 },
      { metricKey: "af_intakt", month: "2026-03", value: 100_000 },
      { metricKey: "af_intakt", month: "2023-11", value: 50_000 },
    ];
    const guard = monthGuard(invoices, published, NOW, units);
    expect(guard.map((g) => [g.month, g.reason])).toEqual([
      ["2023-11", "thin"],
      ["2025-12", "stray"],
      ["2026-02", "thin"],
      ["2026-10", "open"],
    ]);
    expect(guard[2]).toEqual({
      month: "2026-02",
      reason: "thin",
      why: "120\u00a0000\u00a0kr mot 300\u00a0000\u00a0kr publicerat – filen verkar bara ha en del av månaden.",
      replaces: true,
    });
    // 90 000 against 100 000 published is a correction, not a partial month.
    expect(guard.map((g) => g.month)).not.toContain("2026-03");
  });

  it("checks a single month against what is published", () => {
    // A one-month correction export with a fraction of the published month.
    const one = result(["2026-09"], {
      totals: [{ metricKey: "af_intakt", company: "MBAB", month: "2026-09", value: 4_000 }],
    });
    expect(monthGuard(one, [], NOW)).toEqual([]);
    const published = [{ metricKey: "af_intakt", month: "2026-09", value: 100_000 }];
    expect(monthGuard(one, published, NOW, units)).toEqual([
      {
        month: "2026-09",
        reason: "thin",
        why: "4\u00a0000\u00a0kr mot 100\u00a0000\u00a0kr publicerat – filen verkar bara ha en del av månaden.",
        replaces: true,
      },
    ]);
  });

  it("says what happens to a guarded month, following its box", () => {
    const [stray] = monthGuard(invoices, [], NOW, units);
    const [thin] = monthGuard(
      invoices,
      [{ metricKey: "af_intakt", month: "2023-11", value: 50_000 }],
      NOW,
      units,
    );
    expect(guardConsequence(stray!, false)).toBe("Tas inte med.");
    expect(guardConsequence(stray!, true)).toBe("Tas med.");
    expect(guardConsequence(thin!, false)).toBe("Tas inte med (det publicerade värdet behålls).");
    expect(guardConsequence(thin!, true)).toBe("Tas med och ersätter det publicerade värdet.");
    expect(guardSummary(1)).toBe("En månad lämnas utanför om du inte väljer annat.");
    expect(guardSummary(20)).toBe("20 månader lämnas utanför om du inte väljer annat.");
  });

  it("checks ledger files and lists for open months only", () => {
    const ledger = { ...invoices, ledger: { rows: [], accounts: [], objects: [] } };
    expect(monthGuard(ledger as unknown as IngestResult, [], NOW).map((g) => g.reason)).toEqual([
      "open",
    ]);
    const list = { ...invoices, asOfDate: "2026-09-30" };
    expect(monthGuard(list, [], NOW).map((g) => g.month)).toEqual(["2026-10"]);
  });
});
