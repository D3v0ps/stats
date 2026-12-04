// The monthly pack's three table exports, mapped from scratch: their real header rows with
// invented values. Picking the intended report must give suggestions that save as they are
// (no blocking problem), with names removed and each metric and dimension on one column.
import { describe, expect, it } from "vitest";
import type { ColumnMapping } from "@/lib/contracts";
import { xlsxBytes } from "@/lib/ingest/testing/workbooks";
import { IngestService, type InspectResponse } from "./ingest-service";
import { hasBlockingProblems, initialMapping, validateMapping } from "./mapping";
import { suggestDataset } from "./suggest-dataset";
import { SEED_CATALOG } from "./test-fixtures";

type Row = (string | number | null)[];

const SJUK_HEADER = [
  "Leveransansvarig_Id",
  "Leveransansvarig",
  "Frånvaroorsak_Id",
  "Frånvaroorsak",
  "Arbetsställe (Kund)_Id",
  "Arbetsställe (Kund)",
  "Konsult_Id",
  "Konsult",
  "Datum",
  "Frånvarotimmar",
];
const sjukRows: Row[] = Array.from({ length: 24 }, (_, i) => [
  100 + (i % 3),
  ["Coach  Exempel", "Handledare Prov", "Ansvarig Testsson"][i % 3]!,
  i % 2 ? 9 : 10,
  i % 2 ? "SJUK LO" : "SJUK UNI",
  200 + (i % 4),
  ["Kundbolag Alfa AB", "Kundbolag Beta AB - Lager", "Kundbolag Gamma", "Kundbolag Delta"][i % 4]!,
  1000 + i,
  `${["Alfa", "Bravo", "Delta", "Echo"][i % 4]!}${i % 2 ? "  " : " "}Exempelsson`,
  `2026-0${1 + (i % 9)}-1${i % 10}`,
  [4, 5.5, 7.6, 8][i % 4]!,
]);

const MANADS_HEADER = [
  "Kund",
  "År/månad",
  "Timmar",
  "Inkomst",
  "Lön",
  "Kostnad",
  "TB 1",
  "TB 1 (%)",
  "Faktor",
];
const manadsRows: Row[] = Array.from({ length: 12 }, (_, i) => {
  const lon = 10000 + i * 1000;
  const inkomst = lon * 1.7;
  const kostnad = lon * 1.56;
  return [
    `Kundbolag ${i}`,
    `2026-0${1 + (i % 9)}`,
    120 + i,
    inkomst,
    lon,
    kostnad,
    inkomst - kostnad,
    `${Math.round(((inkomst - kostnad) / inkomst) * 100)}%`,
    inkomst / lon,
  ];
});

const WB_HEADER = [
  "Genomförandereferens",
  "Fakturanummer",
  "Ordernummer",
  "Period",
  "Fakturadatum",
  "Förfallodatum",
  "Fakturerat belopp (exkl. moms)",
  "Fakturerat belopp (inkl. moms)",
  "Varav moms",
  "Betalningsstatus",
  "Deltagandegrad",
  "Projekt",
  "Ansvarig coach",
  "Avsändare",
  "Mottagare",
  "Underleverantör",
];
const wbRows: Row[] = Array.from({ length: 30 }, (_, i) => {
  const exkl = 1000 + i * 37;
  return [
    String(900000000 + i * 13),
    String(100000000000 + i),
    `RU2601${String(10 + (i % 18)).padStart(2, "0")}-${1 + (i % 3)}`,
    `2026-0${1 + (i % 9)}-01 - 2026-0${1 + (i % 9)}-28`,
    `2026-0${1 + (i % 9)}-15`,
    `2026-0${1 + (i % 9)}-28`,
    exkl,
    exkl * 1.25,
    exkl * 0.25,
    i % 5 ? "Förfallen" : "Obetald",
    i % 4 ? 100 : 50,
    `Exempelgatan ${i % 5} - Norrby - ROM2 Nivå ${"ABC"[i % 3]}`,
    i % 6 ? ["Coach  Exempel", "Handledare Prov"][i % 2]! : null,
    "Miljonbemanning AB\nBankgiro 000-0000\n5569599318",
    "Arbetsförmedlingen\nKonto 0000\nOrg 000000-0000",
    ["Underlev Ett AB", "INHOUSE", null][i % 3] ?? null,
  ];
});

const service = new IngestService();
let nextId = 0;

async function inspect(header: string[], rows: Row[], datasetKey: string) {
  const fileId = `f${++nextId}`;
  const bytes = xlsxBytes([{ name: "Blad1", rows: [header, ...rows] }]);
  await service.handle({ op: "read", fileId, fileName: `${fileId}.xlsx`, bytes });
  const res = await service.handle({ op: "inspect", fileId, datasetKey });
  if (!res.ok || res.op !== "inspect") throw new Error("inspect failed");
  return res;
}

function mapped(res: InspectResponse, datasetKey: string) {
  const state = initialMapping(res.columns, res.suggestions, {
    datasetKey,
    templateName: "Test",
    catalog: SEED_CATALOG,
  });
  return { state, problems: validateMapping(state, SEED_CATALOG) };
}

const byColumn = (suggestions: ColumnMapping[]) =>
  Object.fromEntries(suggestions.map((s) => [s.column, s]));

describe("monthly pack exports mapped from scratch", () => {
  it("sick leave: hours to sjuktimmar, labels over ids, the consultant by id, names removed", async () => {
    const res = await inspect(SJUK_HEADER, sjukRows, "ip_franvaro");
    expect(suggestDataset(res.signature)).toBe("ip_franvaro");
    const s = byColumn(res.suggestions);
    expect(s["frånvarotimmar"]).toMatchObject({ usage: "measure", metricKey: "sjuktimmar" });
    expect(s.datum).toMatchObject({ usage: "period" });
    expect(s["frånvaroorsak"]).toMatchObject({ usage: "dimension", dimensionKey: "franvarotyp" });
    expect(s["frånvaroorsak_id"]).toMatchObject({ usage: "ignore" });
    expect(s["arbetsställe (kund)"]).toMatchObject({ usage: "dimension", dimensionKey: "kund" });
    expect(s["arbetsställe (kund)_id"]).toMatchObject({ usage: "ignore" });
    expect(s["konsult_id"]).toMatchObject({ usage: "dimension", dimensionKey: "konsult" });
    for (const names of ["konsult", "leveransansvarig"]) {
      expect(s[names]).toMatchObject({ personal: true, keep: false });
    }
    const { problems } = mapped(res, "ip_franvaro");
    expect(hasBlockingProblems(problems)).toBe(false);
  });

  it("Månadsavstämning: inkomst, lön and kostnad to their own metrics; derived figures left out", async () => {
    const res = await inspect(MANADS_HEADER, manadsRows, "ip_fakturering");
    expect(suggestDataset(res.signature)).toBe("ip_fakturering");
    const s = byColumn(res.suggestions);
    expect(s.inkomst).toMatchObject({ usage: "measure", metricKey: "fakturerat_ip" });
    expect(s["lön"]).toMatchObject({ usage: "measure", metricKey: "lonekostnad" });
    expect(s.kostnad).toMatchObject({ usage: "measure", metricKey: "konsultkostnad" });
    expect(s["år/månad"]).toMatchObject({ usage: "period" });
    for (const derived of ["tb 1", "tb 1 (%)", "faktor", "timmar"]) {
      expect(s[derived], derived).toMatchObject({ usage: "ignore" });
    }
    expect(hasBlockingProblems(mapped(res, "ip_fakturering").problems)).toBe(false);

    const hours = await inspect(MANADS_HEADER, manadsRows, "ip_timmar");
    expect(byColumn(hours.suggestions).timmar).toMatchObject({ metricKey: "timmar" });
    expect(hasBlockingProblems(mapped(hours, "ip_timmar").problems)).toBe(false);
  });

  it("Workbuster: the amount excluding VAT only; ids, VAT, grade and coaches left out", async () => {
    const res = await inspect(WB_HEADER, wbRows, "wb_ordrar");
    expect(suggestDataset(res.signature)).toBe("wb_ordrar");
    const s = byColumn(res.suggestions);
    expect(s["fakturerat belopp (exkl. moms)"]).toMatchObject({
      usage: "measure",
      metricKey: "af_intakt",
    });
    for (const out of [
      "fakturerat belopp (inkl. moms)",
      "varav moms",
      "genomförandereferens",
      "fakturanummer",
      "deltagandegrad",
      "förfallodatum",
    ]) {
      expect(s[out], out).toMatchObject({ usage: "ignore" });
    }
    expect(s.deltagandegrad?.type).toBe("percent");
    expect(s.fakturadatum).toMatchObject({ usage: "period" });
    expect(s["underleverantör"]).toMatchObject({
      usage: "dimension",
      dimensionKey: "underleverantor",
    });
    expect(s["ansvarig coach"]).toMatchObject({ personal: true, keep: false });
    expect(hasBlockingProblems(mapped(res, "wb_ordrar").problems)).toBe(false);
  });
});

describe("suggestDataset", () => {
  it("leaves other reports without a guess", () => {
    expect(suggestDataset(["kund", "uppdrag", "anställnings id", "datum", "timmar"])).toBeNull();
    expect(suggestDataset(["gen-nummer", "startdatum", "avbrottsorsak"])).toBeNull();
    expect(suggestDataset(["kund", "fakturerat belopp", "lönekostnad"])).toBe("ip_fakturering");
  });
});
