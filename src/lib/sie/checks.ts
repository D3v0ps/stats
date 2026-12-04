// Review checks for a SIE file: which company it belongs to, which fiscal years
// it covers, the monthly result, and whether the monthly amounts reconcile with
// the file's own #RES balances. Warnings are Swedish (shown in the review step).
import { COMPANIES, type CompanyCode, type LedgerRow, type SieChecks } from "@/lib/contracts";
import { formatDateSv, formatNumber } from "@/lib/core/format-sv";
import { addMonths, dateToMonth, formatMonthLong, monthEndDate } from "@/lib/core/month";
import { basAccountName } from "./bas";
import type { DecodedSie } from "./decode";
import { fromOre, isClosingAccount, isResultAccount, toOre, type LedgerResult } from "./ledger";
import type { SieFile } from "./parse";
import { containsPersonnummer, maskPersonnummer } from "./pii";

export interface BuildChecksInput {
  sie: SieFile;
  decoded: Pick<DecodedSie, "encoding" | "declaredFormat" | "warnings">;
  ledger: LedgerResult;
}

/**
 * "556959-9318", "5569599318", "165569599318" or the VAT number
 * "SE556959931801" -> "556959-9318". Other input is trimmed.
 */
export function normalizeOrgNr(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("16")) digits = digits.slice(2);
  else if (digits.length === 12 && /^\s*SE/i.test(raw) && digits.endsWith("01")) {
    digits = digits.slice(0, 10);
  }
  if (digits.length === 10) return `${digits.slice(0, 6)}-${digits.slice(6)}`;
  return raw.trim() || null;
}

export function resolveCompany(orgNr: string | null | undefined): CompanyCode | null {
  const normalized = normalizeOrgNr(orgNr);
  if (!normalized) return null;
  const codes = Object.keys(COMPANIES) as CompanyCode[];
  return codes.find((code) => COMPANIES[code].orgNr === normalized) ?? null;
}

function plural(n: number, one: string, many: string): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

/** "a", "a och b", "a, b och c" */
function joinSv(items: string[]): string {
  return items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} och ${items.at(-1) ?? ""}`;
}

const YEAR_LABELS: Record<number, string> = { 0: "innevarande", [-1]: "föregående" };

/** True for a totals row that counts in the result (3000–8989). */
export function countsInResult(r: LedgerRow): boolean {
  return r.dimNo === null && isResultAccount(r.account) && !isClosingAccount(r.account);
}

/** The result (revenue positive) per month of one fiscal year, oldest month first. */
export function resultPerMonth(
  rows: readonly LedgerRow[],
  yearOffset: number,
): { month: string; result: number }[] {
  const perMonth = new Map<string, number>();
  for (const r of rows) {
    if (r.yearOffset !== yearOffset || !countsInResult(r)) continue;
    perMonth.set(r.month, (perMonth.get(r.month) ?? 0) + toOre(r.amount));
  }
  return [...perMonth.keys()]
    .sort()
    .map((month) => ({ month, result: fromOre(-(perMonth.get(month) ?? 0)) }));
}

/**
 * Months of the current fiscal year that had ended when the file was made (#GEN) but lie
 * after the day its balances run to (#OMFATTN): the export range stopped short of them.
 */
function monthsNotExported(sie: SieFile): string[] {
  const year = sie.rar.find((r) => r.yearNo === 0);
  if (!sie.omfattn || !sie.gen || !year) return [];
  const out: string[] = [];
  const last = dateToMonth(year.end < sie.gen.date ? year.end : sie.gen.date);
  for (let m = dateToMonth(sie.omfattn); m <= last; m = addMonths(m, 1)) {
    if (monthEndDate(m) > sie.omfattn && monthEndDate(m) < sie.gen.date) out.push(m);
  }
  return out;
}

/** "2025", or "2025/26" for a broken fiscal year. */
function fiscalYearLabel(sie: SieFile, yearOffset: number): string {
  const year = sie.rar.find((r) => r.yearNo === yearOffset);
  if (!year) return `${YEAR_LABELS[yearOffset] ?? `år ${yearOffset}`} räkenskapsår`;
  const start = year.start.slice(0, 4);
  const end = year.end.slice(0, 4);
  return start === end ? start : `${start}/${end.slice(2)}`;
}

/** Closing entries the result leaves out, one note per fiscal year that has them. */
function closingNotes(sie: SieFile, rows: readonly LedgerRow[]): string[] {
  const byYear = new Map<number, Set<number>>();
  for (const r of rows) {
    if (r.dimNo !== null || !isClosingAccount(r.account)) continue;
    const accounts = byYear.get(r.yearOffset) ?? new Set<number>();
    accounts.add(r.account);
    byYear.set(r.yearOffset, accounts);
  }
  return [...byYear.entries()]
    .sort(([a], [b]) => b - a)
    .map(([yearOffset, set]) => {
      const accounts = [...set].sort((a, b) => a - b);
      const year = fiscalYearLabel(sie, yearOffset);
      return accounts.length === 1 && accounts[0] === 8999
        ? `Årets resultat (konto 8999) för ${year} är bokslutsposten och räknas inte i resultatet.`
        : `Bokslutsposterna på konto ${joinSv(accounts.map(String))} för ${year} räknas inte i resultatet.`;
    });
}

export function buildChecks({ sie, decoded, ledger }: BuildChecksInput): SieChecks {
  const warnings: string[] = [...decoded.warnings];
  // A sole trader's #ORGNR is a personnummer, which must never be kept or shown.
  const orgNrIsPersonnummer = sie.orgnr !== null && containsPersonnummer(sie.orgnr);
  const orgNr = orgNrIsPersonnummer ? null : normalizeOrgNr(sie.orgnr);
  const company = resolveCompany(orgNr);
  const known = (Object.keys(COMPANIES) as CompanyCode[])
    .map((c) => `${COMPANIES[c].shortName} ${COMPANIES[c].orgNr}`)
    .join(", ");

  if (orgNrIsPersonnummer) {
    warnings.push(
      "#ORGNR ser ut som ett personnummer och har tagits bort. Filen hör inte till något av bolagen och kan inte publiceras.",
    );
  } else if (!orgNr) {
    warnings.push(`Filen saknar #ORGNR. Bolaget kan inte avgöras (${known}).`);
  } else if (!company) {
    warnings.push(
      `Organisationsnumret ${orgNr} hör inte till något av bolagen (${known}). Filen kan inte publiceras.`,
    );
  }

  if (sie.rar.length === 0) {
    warnings.push("Filen saknar #RAR (räkenskapsår).");
  } else if (!sie.rar.some((r) => r.yearNo === 0)) {
    warnings.push("Filen saknar #RAR 0 (innevarande räkenskapsår).");
  }
  if (sie.sietyp === null) warnings.push("Filen saknar #SIETYP.");
  else if (sie.sietyp !== "4")
    warnings.push(`Filen är SIE typ ${sie.sietyp}; SIE typ 4 förväntas.`);

  if (sie.issueLineCount > 0) {
    warnings.push(
      `${plural(sie.issueLineCount, "rad", "rader")} innehöll fel och lästes inte in helt.`,
    );
  }
  const unknown = Object.entries(sie.unknownLabels).sort(([a], [b]) => (a < b ? -1 : 1));
  if (unknown.length > 0) {
    warnings.push(
      `Okända poster ignorerades: ${unknown.map(([label, n]) => `${label} (${n})`).join(", ")}.`,
    );
  }

  const diag = ledger.diagnostics;
  if (diag.multiObjectRowsIgnored > 0) {
    warnings.push(
      `${plural(diag.multiObjectRowsIgnored, "#PSALDO-rad", "#PSALDO-rader")} med flera objekt ignorerades.`,
    );
  }
  if (diag.otherDimRowsIgnored > 0) {
    const dims = diag.otherDims.map((d) => (sie.dim[d] ? `${d} (${sie.dim[d]})` : `${d}`));
    warnings.push(
      `${plural(diag.otherDimRowsIgnored, "#PSALDO-rad", "#PSALDO-rader")} för ` +
        `${dims.length === 1 ? "dimension" : "dimensionerna"} ${joinSv(dims)} togs inte med; ` +
        "bara kostnadsställen läses och totalerna påverkas inte.",
    );
  }
  if (diag.psaldoOutsideYear > 0) {
    warnings.push(
      `${plural(diag.psaldoOutsideYear, "#PSALDO-rad", "#PSALDO-rader")} ligger utanför sitt räkenskapsår och togs inte med.`,
    );
  }
  if (diag.personalDimsIgnored.length > 0) {
    const dims = diag.personalDimsIgnored.map((d) =>
      sie.dim[d] ? `${d} (${sie.dim[d]})` : `${d}`,
    );
    warnings.push(
      `${dims.length === 1 ? "Dimension" : "Dimensionerna"} ${joinSv(dims)} innehåller personer och togs inte med.`,
    );
  }
  if (diag.personnummerObjectsIgnored > 0) {
    warnings.push(
      `${diag.personnummerObjectsIgnored} objekt med personnummer som kod togs inte med; beloppen räknas som ofördelade.`,
    );
  }
  if (ledger.psaldoMode === "cumulative") {
    warnings.push("#PSALDO innehåller ackumulerade saldon; de har räknats om till månadsbelopp.");
  }
  if (diag.psaldoModeAssumed) {
    warnings.push(
      "Det gick inte att avgöra om #PSALDO är månadsbelopp eller ackumulerade saldon; månadsbelopp har antagits.",
    );
  }
  if (ledger.usedTransFallback) {
    const years = diag.years
      .filter((y) => y.source === "trans")
      .map((y) => YEAR_LABELS[y.yearNo] ?? `år ${y.yearNo}`);
    warnings.push(
      `Filen saknar #PSALDO för resultatkontona (${joinSv(years)} räkenskapsår); ` +
        "månadsbeloppen har beräknats från verifikationerna.",
    );
  }
  if (diag.transDateOutsideYear > 0) {
    warnings.push(
      `${plural(diag.transDateOutsideYear, "transaktion", "transaktioner")} har transaktionsdatum ` +
        "utanför räkenskapsåret; verifikationsdatumet har använts.",
    );
  }
  if (diag.vouchersWithoutDate > 0) {
    warnings.push(
      `${plural(diag.vouchersWithoutDate, "verifikation", "verifikationer")} saknar giltigt datum och togs inte med.`,
    );
  }
  if (diag.vouchersOutsideYears > 0) {
    warnings.push(
      `${plural(diag.vouchersOutsideYears, "verifikation", "verifikationer")} ligger utanför räkenskapsåren och togs inte med.`,
    );
  }

  const currentResult = resultPerMonth(ledger.rows, 0);
  const resultYtd = fromOre(currentResult.reduce((acc, m) => acc + toOre(m.result), 0));
  if (currentResult.length === 0) {
    warnings.push("Filen innehåller inga belopp på resultatkonton (3000–8989) för innevarande år.");
  }
  warnings.push(...closingNotes(sie, ledger.rows));
  // Months from the export month on were not closed: their slices would replace
  // complete data with partial figures until the next export.
  if (sie.gen) {
    const genMonth = dateToMonth(sie.gen.date);
    const open = [...new Set(ledger.rows.map((r) => r.month))].filter((m) => m >= genMonth).sort();
    if (open.length > 0) {
      const one = open.length === 1;
      warnings.push(
        `Filen innehåller belopp för ${joinSv(open.map(formatMonthLong))}, som inte var ` +
          `${one ? "avslutad" : "avslutade"} när filen skapades (${formatDateSv(sie.gen.date)}). ` +
          `Siffrorna för ${one ? "den månaden" : "de månaderna"} kan vara ofullständiga.`,
      );
    }
    const missing = monthsNotExported(sie);
    if (missing.length > 0 && sie.omfattn) {
      const one = missing.length === 1;
      const names = joinSv(missing.map(formatMonthLong));
      warnings.push(
        `${names.charAt(0).toLocaleUpperCase("sv-SE")}${names.slice(1)} saknas i filen ` +
          `(saldon t.o.m. ${formatDateSv(sie.omfattn)}) – exportera om när ` +
          `${one ? `${formatMonthLong(missing[0]!).split(" ")[0]} är bokförd` : "de månaderna är bokförda"}.`,
      );
    }
  }

  // Σ monthly movements per account vs #RES 0.
  const res = new Map<number, number>();
  for (const r of sie.res) {
    if (r.yearNo === 0 && isResultAccount(r.account)) {
      res.set(r.account, (res.get(r.account) ?? 0) + toOre(r.amount));
    }
  }
  const sums = new Map<number, number>();
  for (const r of ledger.rows) {
    if (r.yearOffset === 0 && r.dimNo === null) {
      sums.set(r.account, (sums.get(r.account) ?? 0) + toOre(r.amount));
    }
  }
  const mismatches: SieChecks["resCheck"]["mismatches"] = [];
  if (res.size === 0) {
    warnings.push("Filen saknar #RES för innevarande år; resultatet kunde inte stämmas av.");
  } else {
    const accounts = [...new Set([...res.keys(), ...sums.keys()])].sort((a, b) => a - b);
    for (const account of accounts) {
      const sum = sums.get(account) ?? 0;
      const target = res.get(account) ?? 0;
      if (Math.abs(sum - target) >= 100) {
        mismatches.push({ account, psaldoSum: fromOre(sum), res: fromOre(target) });
      }
    }
    if (mismatches.length > 0) {
      warnings.push(
        `Månadsbeloppen stämmer inte mot #RES för ${plural(mismatches.length, "konto", "konton")}: ` +
          `${mismatches.map((m) => m.account).join(", ")}.`,
      );
    }
  }

  const missingAccounts = [...new Set(ledger.rows.map((r) => r.account))].filter(
    (a) => sie.konto[a] === undefined && basAccountName(a) === null,
  );
  if (missingAccounts.length > 0) {
    warnings.push(
      `Kontonamn saknas (#KONTO) för: ${missingAccounts.sort((a, b) => a - b).join(", ")}.`,
    );
  }
  const missingObjects = [
    ...new Set(
      ledger.rows
        .filter((r) => r.dimNo !== null && r.objectCode !== null)
        .filter((r) => sie.objekt[r.dimNo as number]?.[r.objectCode as string] === undefined)
        .map((r) => `${r.dimNo}:${r.objectCode}`),
    ),
  ].sort();
  if (missingObjects.length > 0) {
    warnings.push(`Objektnamn saknas (#OBJEKT) för: ${missingObjects.join(", ")}.`);
  }

  return {
    orgNr,
    companyName: sie.fnamn === null ? null : maskPersonnummer(sie.fnamn),
    company,
    encoding: decoded.encoding,
    declaredFormat:
      decoded.declaredFormat === null ? null : maskPersonnummer(decoded.declaredFormat),
    fiscalYears: sie.rar.map(({ yearNo, start, end }) => ({ yearNo, start, end })),
    resultPerMonth: currentResult,
    resultYtd,
    resCheck: { ok: mismatches.length === 0, mismatches },
    usedTransFallback: ledger.usedTransFallback,
    // Warnings quote file content (object codes, #FORMAT, org numbers).
    warnings: warnings.map(maskPersonnummer),
  };
}
