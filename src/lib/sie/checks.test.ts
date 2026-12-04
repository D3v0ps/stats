import { describe, expect, it } from "vitest";
import { decodeCp437, encodeCp437 } from "@/lib/core/cp437";
import { buildChecks, normalizeOrgNr, resolveCompany, resultPerMonth } from "./checks";
import { decodeSie } from "./decode";
import { toLedger } from "./ledger";
import { parseSie } from "./parse";
import { readSieFixture, readSieTruth, SIE_FIXTURES } from "./test-fixtures";

function checksFor(bytes: Uint8Array) {
  const decoded = decodeSie(bytes);
  const sie = parseSie(decoded.text);
  const ledger = toLedger(sie, resolveCompany(sie.orgnr) ?? "MBAB");
  return buildChecks({ sie, decoded, ledger });
}

const checksForText = (text: string) => checksFor(encodeCp437(text));

const ore = (kr: number) => Math.round(kr * 100);

describe("org numbers", () => {
  it("normalizes to NNNNNN-NNNN", () => {
    expect(normalizeOrgNr("556959-9318")).toBe("556959-9318");
    expect(normalizeOrgNr("5569599318")).toBe("556959-9318");
    expect(normalizeOrgNr(" 556959 9318 ")).toBe("556959-9318");
    expect(normalizeOrgNr("16556959-9318")).toBe("556959-9318");
    expect(normalizeOrgNr("SE556959931801")).toBe("556959-9318");
    expect(normalizeOrgNr("se 556959-9318 01")).toBe("556959-9318");
    expect(normalizeOrgNr("SE556959931802")).toBe("SE556959931802");
    expect(normalizeOrgNr("")).toBeNull();
    expect(normalizeOrgNr(null)).toBeNull();
  });

  it("resolves the two companies and nothing else", () => {
    expect(resolveCompany("5569599318")).toBe("MBAB");
    expect(resolveCompany("556959-9318")).toBe("MBAB");
    expect(resolveCompany("5592089071")).toBe("MBR");
    expect(resolveCompany("559208-9071")).toBe("MBR");
    expect(resolveCompany("SE559208907101")).toBe("MBR");
    expect(resolveCompany("556677-8890")).toBeNull();
    expect(resolveCompany(null)).toBeNull();
  });
});

describe.each(SIE_FIXTURES)("buildChecks(%s)", (name) => {
  const truth = readSieTruth(name);
  const checks = checksFor(readSieFixture(name));
  const current = truth.years["0"];

  it("identifies the company and file", () => {
    expect(checks.company).toBe(truth.company);
    expect(checks.orgNr).toBe(truth.orgNr);
    expect(checks.companyName).toBe(truth.companyName);
    expect(checks.encoding).toBe(truth.encoding);
    expect(checks.declaredFormat).toBe(truth.declaredFormat);
    expect(checks.usedTransFallback).toBe(truth.usedTransFallback);
    expect(checks.fiscalYears).toEqual(
      Object.entries(truth.fiscalYears)
        .map(([yearNo, y]) => ({ yearNo: Number(yearNo), ...y }))
        .sort((a, b) => b.yearNo - a.yearNo),
    );
  });

  it("computes the result per month and year to date of the current year", () => {
    expect(checks.resultPerMonth.map((r) => [r.month, ore(r.result)])).toEqual(
      Object.entries(current?.resultPerMonth ?? {}).map(([m, v]) => [m, ore(v)]),
    );
    expect(ore(checks.resultYtd)).toBe(ore(current?.resultYtd ?? NaN));
  });

  it("reconciles with #RES", () => {
    expect(checks.resCheck).toEqual({ ok: true, mismatches: [] });
  });
});

describe("buildChecks warnings on fixtures", () => {
  const projects = /#PSALDO-rader? för dimension 6 \(Projekt\) togs inte med; bara kostnadsställen/;
  it.each([
    ["mbab_2026_psaldo.se", [/#PSALDO-rader med flera objekt/, projects]],
    ["mbab_2026_cumulative.se", [/flera objekt/, projects, /ackumulerade saldon/]],
    [
      "mbr_2026_trans_only.se",
      [
        /saknar #PSALDO för resultatkontona \(innevarande räkenskapsår\)/,
        /2 transaktioner har transaktionsdatum utanför/,
      ],
    ],
    [
      "mbab_declared_pc8_but_1252.se",
      [/anger #FORMAT PC8 men är kodad som Windows-1252/, /flera objekt/, projects],
    ],
    ["mbr_broken_fy.se", []],
    ["unknown_org.se", [/556677-8890 hör inte till något av bolagen/, /flera objekt/, projects]],
  ])("%s", (name, patterns) => {
    const { warnings } = checksFor(readSieFixture(name));
    expect(warnings).toHaveLength(patterns.length);
    patterns.forEach((p, i) => expect(warnings[i]).toMatch(p));
  });
});

describe("resCheck", () => {
  it("detects a tampered #RES", () => {
    const text = decodeCp437(readSieFixture("mbab_2026_psaldo.se"));
    const line = /^#RES 0 5010 (\S+)$/m.exec(text);
    expect(line).not.toBeNull();
    const original = Number(line?.[1]);
    const tampered = text.replace(line?.[0] ?? "", `#RES 0 5010 ${(original + 1000).toFixed(2)}`);
    const checks = checksForText(tampered);
    expect(checks.resCheck.ok).toBe(false);
    expect(checks.resCheck.mismatches).toEqual([
      { account: 5010, psaldoSum: original, res: original + 1000 },
    ]);
    expect(checks.warnings.some((w) => /stämmer inte mot #RES för 1 konto: 5010/.test(w))).toBe(
      true,
    );
  });

  it("tolerates differences below one krona", () => {
    const text = decodeCp437(readSieFixture("mbab_2026_psaldo.se"));
    const line = /^#RES 0 5010 (\S+)$/m.exec(text);
    const nudged = text.replace(
      line?.[0] ?? "",
      `#RES 0 5010 ${(Number(line?.[1]) + 0.99).toFixed(2)}`,
    );
    expect(checksForText(nudged).resCheck.ok).toBe(true);
  });

  it("flags accounts that have movements but no #RES, and #RES without movements", () => {
    const checks = checksForText(
      [
        "#SIETYP 4",
        "#ORGNR 556959-9318",
        "#RAR 0 20260101 20261231",
        "#RES 0 3041 -100.00",
        "#RES 0 6110 20.00",
        "#PSALDO 0 202601 3041 {} -100.00",
        "#PSALDO 0 202601 5010 {} 30.00",
      ].join("\r\n"),
    );
    expect(checks.resCheck.mismatches).toEqual([
      { account: 5010, psaldoSum: 30, res: 0 },
      { account: 6110, psaldoSum: 0, res: 20 },
    ]);
  });

  it("warns instead of failing when #RES is missing", () => {
    const checks = checksForText(
      [
        "#SIETYP 4",
        "#ORGNR 5592089071",
        "#RAR 0 20260101 20261231",
        "#PSALDO 0 202601 3041 {} -100.00",
      ].join("\r\n"),
    );
    expect(checks.company).toBe("MBR");
    expect(checks.resCheck).toEqual({ ok: true, mismatches: [] });
    expect(checks.warnings.some((w) => w.includes("saknar #RES"))).toBe(true);
    expect(checks.resultPerMonth).toEqual([{ month: "2026-01", result: 100 }]);
    expect(checks.resultYtd).toBe(100);
  });
});

describe("structural warnings", () => {
  it("reports missing #ORGNR, #RAR, #SIETYP and an empty file", () => {
    const checks = checksForText("#FLAGGA 0\r\n#FORMAT PC8\r\n");
    expect(checks.company).toBeNull();
    expect(checks.orgNr).toBeNull();
    expect(checks.fiscalYears).toEqual([]);
    expect(checks.resultPerMonth).toEqual([]);
    expect(checks.resultYtd).toBe(0);
    expect(checks.warnings).toEqual([
      expect.stringMatching(/saknar #ORGNR/),
      "Filen saknar #RAR (räkenskapsår).",
      "Filen saknar #SIETYP.",
      expect.stringMatching(/inga belopp på resultatkonton/),
      expect.stringMatching(/saknar #RES/),
    ]);
  });

  it("reports a missing current year, another SIE type, unknown labels, parse issues and names", () => {
    const checks = checksForText(
      [
        "#FORMAT PC8",
        "#SIETYP 3",
        "#ORGNR 556959-9318",
        "#RAR -1 20250101 20251231",
        "#FOO 1",
        "#FOO 2",
        "#BAR",
        "#RES -1 3041 abc",
        '#PSALDO -1 202501 3041 {1 "999"} -10.00',
        "#PSALDO -1 202501 3041 {} -10.00",
      ].join("\r\n"),
    );
    expect(checks.warnings).toEqual([
      "Filen saknar #RAR 0 (innevarande räkenskapsår).",
      "Filen är SIE typ 3; SIE typ 4 förväntas.",
      "1 rad innehöll fel och lästes inte in helt.",
      "Okända poster ignorerades: #BAR (1), #FOO (2).",
      expect.stringMatching(/inga belopp på resultatkonton/),
      expect.stringMatching(/saknar #RES för innevarande år/),
      "Kontonamn saknas (#KONTO) för: 3041.",
      "Objektnamn saknas (#OBJEKT) för: 1:999.",
    ]);
  });

  it("reports vouchers outside the fiscal years and without a date", () => {
    const checks = checksForText(
      [
        "#FORMAT PC8",
        "#SIETYP 4",
        "#ORGNR 556959-9318",
        "#RAR 0 20260101 20261231",
        '#KONTO 3041 "Försäljning"',
        '#VER A 1 20240105 "gammal"',
        "{",
        "#TRANS 3041 {} -5.00",
        "}",
        '#VER A 2 2026 "inget datum"',
        "{",
        "#TRANS 3041 {} -5.00",
        "}",
        '#VER A 3 20260105 "ok"',
        "{",
        "#TRANS 3041 {} -5.00",
        "}",
      ].join("\r\n"),
    );
    expect(checks.warnings).toEqual([
      "1 rad innehöll fel och lästes inte in helt.",
      "Filen saknar #PSALDO för resultatkontona (innevarande räkenskapsår); månadsbeloppen har beräknats från verifikationerna.",
      "1 verifikation saknar giltigt datum och togs inte med.",
      "1 verifikation ligger utanför räkenskapsåren och togs inte med.",
      expect.stringMatching(/saknar #RES/),
    ]);
    expect(checks.resultPerMonth).toEqual([{ month: "2026-01", result: 5 }]);
  });
});

describe("review fixes", () => {
  it("counts lines, not issues, and does not claim rows with a kept value were skipped", () => {
    const checks = checksForText(
      [
        "#FORMAT PC8",
        "#SIETYP 4",
        "#ORGNR 556959-9318",
        "#RAR 0 20260101 20261231",
        '#KONTO 3041 "Försäljning"',
        "#RES 0 3041 -5.00",
        "#RES x 12 abc",
        '#VER A 1 20260105 "x"',
        "{",
        "#TRANS 3041 {} -5.00 2026",
        "#TRANS 1930 {} 5.00",
        "}",
      ].join("\r\n"),
    );
    expect(checks.warnings).toContain("2 rader innehöll fel och lästes inte in helt.");
  });

  it("names both years when the voucher fallback is used for them", () => {
    const checks = checksForText(
      [
        "#FORMAT PC8",
        "#SIETYP 4",
        "#ORGNR 556959-9318",
        "#RAR 0 20260101 20261231",
        "#RAR -1 20250101 20251231",
        '#KONTO 3041 "Försäljning"',
        '#VER A 1 20260105 "x"',
        "{",
        "#TRANS 3041 {} -5.00",
        "}",
        '#VER A 1 20250105 "x"',
        "{",
        "#TRANS 3041 {} -5.00",
        "}",
      ].join("\r\n"),
    );
    expect(checks.warnings).toContain(
      "Filen saknar #PSALDO för resultatkontona (innevarande och föregående räkenskapsår); månadsbeloppen har beräknats från verifikationerna.",
    );
  });

  it("warns about months that were still open when the file was generated", () => {
    const lines = [
      "#FORMAT PC8",
      "#SIETYP 4",
      '#GEN 20261005 "x"',
      "#ORGNR 556959-9318",
      "#RAR 0 20260101 20261231",
      '#KONTO 5010 "Lokalhyra"',
      "#RES 0 5010 300.00",
      "#PSALDO 0 202609 5010 {} 100.00",
      "#PSALDO 0 202610 5010 {} 100.00",
      "#PSALDO 0 202612 5010 {} 100.00",
    ];
    expect(checksForText(lines.join("\r\n")).warnings).toContain(
      "Filen innehåller belopp för oktober 2026 och december 2026, som inte var avslutade när filen skapades (5 okt 2026). Siffrorna för de månaderna kan vara ofullständiga.",
    );
    const closed = lines
      .filter((l) => !/20261[02] /.test(l))
      .map((l) => (l.startsWith("#RES") ? "#RES 0 5010 100.00" : l));
    expect(checksForText(closed.join("\r\n")).warnings.some((w) => w.includes("avslutade"))).toBe(
      false,
    );
  });

  it("does not warn about open months for the fixtures (exported after their last month)", () => {
    for (const name of SIE_FIXTURES) {
      const checks = checksFor(readSieFixture(name));
      expect(
        checks.warnings.some((w) => w.includes("avslutade")),
        name,
      ).toBe(false);
    }
  });

  it("warns about #PSALDO periods outside the fiscal year", () => {
    const checks = checksForText(
      [
        "#FORMAT PC8",
        "#SIETYP 4",
        "#ORGNR 556959-9318",
        "#RAR 0 20260101 20261231",
        '#KONTO 3041 "Försäljning"',
        "#RES 0 3041 -5.00",
        "#PSALDO 0 202601 3041 {} -5.00",
        "#PSALDO 0 202512 3041 {} -7.00",
      ].join("\r\n"),
    );
    expect(checks.warnings).toContain(
      "1 #PSALDO-rad ligger utanför sitt räkenskapsår och togs inte med.",
    );
    expect(checks.resCheck.ok).toBe(true);
  });
});

describe("closing accounts", () => {
  // 2025 is closed: 8999 Årets resultat books the year's result (+400) back in December.
  const closedYear = [
    "#FORMAT PC8",
    "#SIETYP 4",
    "#ORGNR 556959-9318",
    "#RAR 0 20260101 20261231",
    "#RAR -1 20250101 20251231",
    '#DIM 1 "Kostnadsställe"',
    '#OBJEKT 1 "8" "Gemensamt"',
    '#KONTO 3041 "Försäljning"',
    '#KONTO 7010 "Löner"',
    '#KONTO 8999 "Årets resultat"',
    "#RES 0 3041 -100.00",
    "#RES -1 3041 -1000.00",
    "#RES -1 7010 600.00",
    "#RES -1 8999 400.00",
    "#PSALDO 0 202601 3041 {} -100.00",
    "#PSALDO -1 202511 3041 {} -1000.00",
    "#PSALDO -1 202512 7010 {} 600.00",
    "#PSALDO -1 202512 8999 {} 400.00",
    '#PSALDO -1 202512 8999 {1 "8"} 400.00',
  ];

  it("leaves 8990–8999 out of the result but keeps them as ledger rows", () => {
    const decoded = decodeSie(encodeCp437(closedYear.join("\r\n")));
    const sie = parseSie(decoded.text);
    const ledger = toLedger(sie, "MBAB");
    const checks = buildChecks({ sie, decoded, ledger });
    expect(ledger.rows.filter((r) => r.account === 8999)).toHaveLength(2);
    expect(checks.resultPerMonth).toEqual([{ month: "2026-01", result: 100 }]);
    expect(checks.resCheck.ok).toBe(true);
    // The closed year's result is the real one (400), not zero.
    expect(resultPerMonth(ledger.rows, -1)).toEqual([
      { month: "2025-11", result: 1000 },
      { month: "2025-12", result: -600 },
    ]);
    expect(checks.warnings).toEqual([
      "Årets resultat (konto 8999) för 2025 är bokslutsposten och räknas inte i resultatet.",
    ]);
  });

  it("names every closing account of a year", () => {
    const checks = checksForText(
      [
        ...closedYear,
        '#KONTO 8990 "Resultat"',
        "#RES 0 8990 50.00",
        "#PSALDO 0 202601 8990 {} 50.00",
      ].join("\r\n"),
    );
    expect(checks.resultPerMonth).toEqual([{ month: "2026-01", result: 100 }]);
    expect(checks.warnings).toEqual([
      "Bokslutsposterna på konto 8990 för 2026 räknas inte i resultatet.",
      "Årets resultat (konto 8999) för 2025 är bokslutsposten och räknas inte i resultatet.",
    ]);
  });
});

describe("export range and names", () => {
  const base = [
    "#FORMAT PC8",
    "#SIETYP 4",
    "#ORGNR 556959-9318",
    "#RAR 0 20260101 20261231",
    '#KONTO 3041 "Försäljning"',
    "#RES 0 3041 -100.00",
    "#PSALDO 0 202610 3041 {} -100.00",
  ];

  it("names ended months the export range left out", () => {
    const one = checksForText([...base, "#GEN 20261204", "#OMFATTN 20261031"].join("\r\n"));
    expect(one.warnings).toEqual([
      "November 2026 saknas i filen (saldon t.o.m. 31 okt 2026) – exportera om när november är bokförd.",
    ]);
    const two = checksForText([...base, "#GEN 20270115", "#OMFATTN 20261031"].join("\r\n"));
    expect(two.warnings).toEqual([
      "November 2026 och december 2026 saknas i filen (saldon t.o.m. 31 okt 2026) – exportera om när de månaderna är bokförda.",
    ]);
  });

  it("says nothing when the export runs to the last ended month", () => {
    for (const range of [
      ["#GEN 20261105", "#OMFATTN 20261031"],
      ["#GEN 20261204", "#OMFATTN 20261130"],
      ["#GEN 20261204"],
    ]) {
      expect(checksForText([...base, ...range].join("\r\n")).warnings, range.join(" ")).toEqual([]);
    }
  });

  it("gives accounts without #KONTO their BAS name instead of a warning", () => {
    const checks = checksForText(
      [...base, "#GEN 20261105", "#RES 0 8980 86.00", "#PSALDO 0 202610 8980 {} 86.00"].join(
        "\r\n",
      ),
    );
    expect(checks.warnings).toEqual([]);
    const unknown = checksForText(
      [...base, "#GEN 20261105", "#RES 0 6993 5.00", "#PSALDO 0 202610 6993 {} 5.00"].join("\r\n"),
    );
    expect(unknown.warnings).toEqual(["Kontonamn saknas (#KONTO) för: 6993."]);
  });

  it("names the dimensions whose #PSALDO rows are left out", () => {
    const checks = checksForText(
      [
        ...base,
        "#GEN 20261105",
        '#DIM 6 "Projekt"',
        '#PSALDO 0 202610 3041 {6 "P1"} -60.00',
        '#PSALDO 0 202610 3041 {6 "P2"} -40.00',
      ].join("\r\n"),
    );
    expect(checks.warnings).toEqual([
      "2 #PSALDO-rader för dimension 6 (Projekt) togs inte med; bara kostnadsställen läses och totalerna påverkas inte.",
    ]);
  });
});
