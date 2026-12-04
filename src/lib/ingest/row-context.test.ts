import { describe, expect, it } from "vitest";
import type { CompanySource, ParseIssue } from "@/lib/contracts";
import { companyResolver } from "./row-context";
import type { WorkingTable } from "./working";

const table = (cells: (string | null)[]): WorkingTable => ({
  columns: ["avsändare"],
  rows: cells.map((v, i) => ({ sourceRow: i + 2, values: { avsändare: v } })),
});

function resolve(cells: (string | null)[], mapping: Record<string, "MBAB" | "MBR"> = {}) {
  const source: CompanySource = { kind: "column", column: "avsändare", mapping };
  const t = table(cells);
  const issues: ParseIssue[] = [];
  const of = companyResolver(source, t, undefined, issues);
  if (!of) throw new Error("no resolver");
  return t.rows.map((row) => of(row));
}

describe("companyResolver – company column", () => {
  it("finds the company on a line of a multi-line sender cell or by its org number", () => {
    // Invented account lines; the org numbers are the companies' own.
    expect(
      resolve([
        "Miljonbemanning AB\nBankgiro 000-0000\n5569599318",
        "Miljonbemanning Restart AB\r\nBankgiro 000-0001\r\n559208-9071",
        "Avsändare okänd\n556959-9318",
        "MB Restart\nKonto 1234",
      ]),
    ).toEqual([
      { ok: true, value: "MBAB" },
      { ok: true, value: "MBR" },
      { ok: true, value: "MBAB" },
      { ok: true, value: "MBR" },
    ]);
  });

  it("uses the template's own mapping for a line too", () => {
    expect(resolve(["Vårt bolag\nKonto 1234"], { "vårt bolag": "MBR" })).toEqual([
      { ok: true, value: "MBR" },
    ]);
  });

  it("refuses unknown or contradicting companies instead of guessing", () => {
    expect(
      resolve([
        "Annat Bolag AB\nBankgiro 000-0000\n5560000000",
        "Miljonbemanning AB\n5592089071",
        null,
      ]),
    ).toEqual([
      {
        ok: false,
        detail: 'Okänt bolag "Annat Bolag AB\nBankgiro 000-0000\n5560000000"',
      },
      { ok: false, detail: 'Okänt bolag "Miljonbemanning AB\n5592089071"' },
      { ok: false, detail: "Bolag saknas" },
    ]);
  });

  it("still takes a single-line name or org number as before", () => {
    expect(resolve(["MB AB", "5592089071", "Okänt"])).toEqual([
      { ok: true, value: "MBAB" },
      { ok: true, value: "MBR" },
      { ok: false, detail: 'Okänt bolag "Okänt"' },
    ]);
  });
});
