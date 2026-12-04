// The monthly file pack dropped on the upload page with nothing but the built-in templates
// (src/lib/import-ui/builtin-templates.ts): the ingest service reads and recognizes each
// synthetic export, planJobs plans the cards, and every card runs as it is, without a
// mapping or a choice. The facts must equal the independently computed truth.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IngestResult } from "@/lib/contracts";
import { normalizeValue } from "@/lib/core/normalize";
import { BUILTIN_TEMPLATES } from "@/lib/import-ui/builtin-templates";
import {
  IngestService,
  type ApplyResponse,
  type IngestResponse,
  type ReadResponse,
  type RecognizeResponse,
} from "@/lib/import-ui/ingest-service";
import { monthGuard } from "@/lib/import-ui/months";
import { requiredChoices } from "@/lib/import-ui/queue";
import {
  planJobs,
  templateHeaderRows,
  templateHints,
  toRecognitionTemplate,
  type Job,
} from "@/lib/import-ui/recognition";
import { readWorkbook } from "@/lib/ingest";
import {
  SIE_FIXTURES,
  factMap,
  manifestEntries,
  readFixture,
  readTruth,
  templatesOf,
  type ManifestEntry,
} from "./manifest";

const pack = manifestEntries().filter((e) => e.builtinTemplates);
const recognitionTemplates = BUILTIN_TEMPLATES.map((t) => toRecognitionTemplate(t));
const service = new IngestService();
const TODAY = "2026-12-04";

function ok<T extends IngestResponse>(res: IngestResponse): T {
  if (!res.ok) throw new Error(res.error);
  return res as T;
}

async function drop(entry: ManifestEntry): Promise<{ jobs: Job[]; results: IngestResult[] }> {
  const read = ok<ReadResponse>(
    await service.handle({
      op: "read",
      fileId: entry.file,
      fileName: entry.file,
      bytes: readFixture(entry.file),
    }),
  );
  const rec = ok<RecognizeResponse>(
    await service.handle({
      op: "recognize",
      fileId: entry.file,
      hints: templateHints(recognitionTemplates),
      today: TODAY,
      headerRows: templateHeaderRows(recognitionTemplates),
    }),
  );
  const jobs = planJobs({
    defaultSheet: rec.defaultSheet,
    sheetForHint: rec.sheetForHint,
    signatures: Object.fromEntries(Object.entries(rec.sheets).map(([k, v]) => [k, v.signature])),
    signaturesAt: rec.signaturesAt,
    sheetOrder: read.sheets.map((s) => s.name),
    companies: Object.fromEntries(
      Object.entries(rec.sheets).map(([k, v]) => [k, v.companySuggestion]),
    ),
    templates: recognitionTemplates,
  });
  const results: IngestResult[] = [];
  for (const job of jobs) {
    if (job.kind !== "known") continue;
    const template = BUILTIN_TEMPLATES.find((t) => t.id === job.template.id)!;
    const res = await service.handle({
      op: "apply",
      fileId: entry.file,
      template,
      choices: {},
      aliases: {},
      sheetName: job.sheetName,
    });
    results.push(ok<ApplyResponse>(res).result);
  }
  return { jobs, results };
}

/** Every string anywhere in a value (object keys included), normalized. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(normalizeValue(value));
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(normalizeValue(k));
      strings(v, out);
    }
  }
  return out;
}

/** Cells of the named columns on a fixture's first sheet (raw text, normalized). */
function columnTexts(entry: ManifestEntry, headers: string[]): string[] {
  const sheet = readWorkbook(readFixture(entry.file), entry.file).sheets[0]!;
  const header = sheet.rows[0]!.map((c) => normalizeValue(String(c.v ?? "")));
  const columns = headers.map((h) => header.indexOf(h)).filter((i) => i >= 0);
  return sheet.rows
    .slice(1)
    .flatMap((row) => columns.map((c) => normalizeValue(String(row[c]?.v ?? ""))))
    .filter((t) => t !== "");
}

describe("the built-in templates", () => {
  it("are what the fixture manifest intends for the monthly pack", () => {
    const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
    expect(pack.map((e) => e.file).sort()).toEqual([
      "intelliplan_sjuk_MBAB_202401-202403.xlsx",
      "manadsavstamning_bemanning_2024.xlsx",
      "workbuster_fakturor_MBAB_2024.xlsx",
    ]);
    expect(pack.flatMap((e) => templatesOf(e)).sort(byName)).toEqual(
      BUILTIN_TEMPLATES.map((t) => ({ ...t, id: undefined })).sort(byName),
    );
  });
});

describe.each(pack.map((e) => [e.file, e] as const))("%s dropped as it is", (_file, entry) => {
  let dropped: Awaited<ReturnType<typeof drop>>;
  const run = async () => (dropped ??= await drop(entry));

  it("gets one known card per dataset on its own sheet and no card for the other sheet", async () => {
    const { jobs } = await run();
    const sheet = Array.isArray(entry.layout) ? entry.layout[0]?.sheet : undefined;
    expect(jobs.map((j) => [j.kind, j.sheetName])).toEqual(
      entry.datasetKeys.map(() => ["known", sheet]),
    );
    expect(jobs.map((j) => (j.kind === "known" ? j.template.datasetKey : null))).toEqual(
      entry.datasetKeys,
    );
    // Company and period are part of the template: nothing to choose.
    for (const job of jobs) {
      const template = BUILTIN_TEMPLATES.find(
        (t) => job.kind === "known" && t.id === job.template.id,
      );
      expect(requiredChoices(template!.config)).toEqual({
        month: false,
        company: false,
        asOfDate: false,
      });
    }
  });

  it("produces exactly the truth's facts", async () => {
    const { results } = await run();
    const app = factMap(
      results.flatMap((r) => r.facts),
      { dropZeros: false },
    );
    const truth = factMap(readTruth(entry), { dropZeros: false });
    expect([...truth.keys()].filter((k) => !app.has(k))).toEqual([]);
    expect([...app.keys()].filter((k) => !truth.has(k))).toEqual([]);
    const off = [...truth].filter(([k, v]) => Math.abs((app.get(k) ?? 0) - v) > 1e-6);
    expect(off).toEqual([]);
    for (const r of results) {
      expect(r.companies).toEqual(["MBAB"]);
      expect(r.report.issues.filter((i) => i.severity === "error")).toEqual([]);
      // No row with numbers is lost and the headers match the template.
      expect(r.report.warnings.filter((w) => /kunde inte läsas|skiljer sig/.test(w))).toEqual([]);
    }
  });

  it("leaves out by default only the stray months the generator put in", async () => {
    const { results } = await run();
    for (const r of results) {
      const guarded = monthGuard(r, [], new Date(`${TODAY}T12:00:00Z`));
      expect(guarded.map((g) => `${g.month} ${g.reason}`)).toEqual(
        (entry.strayMonths ?? []).map((m) => `${m} stray`),
      );
    }
  });

  it("keeps names, participant references and order numbers out of the results", async () => {
    const { results } = await run();
    const personal = columnTexts(entry, [
      "konsult",
      "leveransansvarig",
      "ansvarig coach",
      "genomförandereferens",
      "ordernummer",
    ]);
    // The reconciliation names no person; the other two exports do.
    expect(personal.length > 0).toBe(!entry.datasetKeys.includes("ip_timmar"));
    const texts = results.flatMap((r) => strings(r));
    expect(personal.filter((p) => texts.some((t) => t.includes(p)))).toEqual([]);
  });
});

describe("the other fixture files", () => {
  const others = manifestEntries().filter((e) => !e.builtinTemplates);

  it.each(others.map((e) => [e.file, e] as const))(
    "%s is still a new report type for the built-ins, not a known or changed one",
    async (_file, entry) => {
      const { jobs } = await drop(entry);
      expect(jobs.map((j) => j.kind)).toEqual(jobs.map(() => "new"));
    },
  );
});

describe("the monthly reconciliation", () => {
  it("names March's subtotal that does not add up", async () => {
    const entry = pack.find((e) => e.file === "manadsavstamning_bemanning_2024.xlsx")!;
    const { results } = await drop(entry);
    for (const r of results) {
      expect(r.report.warnings.filter((w) => w.startsWith("Delsumman på rad"))).toHaveLength(1);
    }
  });
});

describe("the pack's SIE files", () => {
  it.each([
    ["mbab_2024_closed_prev_year.se", "MBAB"],
    ["mbr_2024.se", "MBR"],
  ])("%s is ready without a template, for %s", async (file, company) => {
    const read = ok<ReadResponse>(
      await service.handle({
        op: "read",
        fileId: file,
        fileName: file,
        bytes: new Uint8Array(readFileSync(join(SIE_FIXTURES, file))),
      }),
    );
    expect(read.format).toBe("sie");
    expect(read.sie?.companies).toEqual([company]);
    expect(read.sie?.slices.some((s) => s.month === "2024-02")).toBe(true);
  });
});
