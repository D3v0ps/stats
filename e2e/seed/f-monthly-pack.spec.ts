// Spec F: the monthly file pack as it is dropped every month: the Bemanning reconciliation,
// Intelliplan's sick-leave report, Workbuster's invoices and both companies' SIE files at once.
// The built-in templates read every file without a mapping, the new customers are asked about
// once for all files, the stray invoice months stay out by default, and everything is published
// together. The overview, Utforska and the catalog are then checked against the fixtures' truth.
// The pack's months are 2024, so nothing the earlier seed specs published is replaced.
import type { Locator, Page } from "@playwright/test";
import { formatAmount, formatNumber } from "@/lib/core/format-sv";
import { formatMonthShort } from "@/lib/core/month";
import { EXPLORE_PRESETS } from "@/lib/dashboard/presets";
import { formatMonthSpan } from "@/lib/import-ui/months";
import { expect, test } from "../fixtures";
import { createE2eAdminClient } from "../helpers/admin";
import { resolveLocalSupabase } from "../helpers/local-supabase";
import {
  fixtureFile,
  kpiText,
  ledgerGroupTotal,
  metricName,
  monthlyPackPersonalValues,
  reviewText,
  sieFile,
  sieTruth,
  total,
  truthFacts,
  type TruthFact,
} from "../helpers/truth";
import {
  SLOW,
  addFiles,
  comparisonRow,
  expectPhase,
  expectReviewValue,
  openUploadPage,
  queueCard,
  reviewPanel,
} from "../helpers/upload";

test.describe.configure({ mode: "serial" });

const RECONCILIATION = "manadsavstamning_bemanning_2024.xlsx";
const SICK_LEAVE = "intelliplan_sjuk_MBAB_202401-202403.xlsx";
const INVOICES = "workbuster_fakturor_MBAB_2024.xlsx";
const SIE_MBAB = "mbab_2024_closed_prev_year.se";
const SIE_MBR = "mbr_2024.se";

const HOURS_TEMPLATE = "Bemanning – månadsavstämning (timmar)";
const BILLING_TEMPLATE = "Bemanning – månadsavstämning (fakturerat, lön, kostnad)";

const MONTH = "2024-02";
/** The sick-leave report names two workplaces of one reconciliation customer. */
const WORKPLACE_OF = {
  "Kundbolag Beta AB - Lager": "Kundbolag Beta AB",
  "Kundbolag Beta AB- Kundtjänst": "Kundbolag Beta AB",
} as const satisfies Record<string, string>;

const RECONCILED = truthFacts(RECONCILIATION);
const SICK = truthFacts(SICK_LEAVE);
const INVOICED = truthFacts(INVOICES);

const monthsOf = (facts: readonly TruthFact[]) => [...new Set(facts.map((f) => f.month))].sort();
/** Late invoices for an old period and one early row of the next month (strayMonths). */
const STRAY_MONTHS = ["2023-11", "2024-05"];
const INVOICE_MONTHS = monthsOf(INVOICED).filter((m) => !STRAY_MONTHS.includes(m));
const published = (metrics: number, months: string[]) =>
  `Publicerat: ${formatNumber(metrics)} mått, ${formatMonthSpan(months)}, MB AB.`;

/** Totals of a metric per value of one dimension in one month, workplaces as their customer. */
function monthTotalsBy(facts: readonly TruthFact[], metricKey: string, dim: string) {
  const totals = new Map<string, number>();
  for (const f of facts) {
    if (f.metricKey !== metricKey || f.month !== MONTH) continue;
    const raw = f.dims[dim] ?? "";
    const key = WORKPLACE_OF[raw as keyof typeof WORKPLACE_OF] ?? raw;
    totals.set(key, (totals.get(key) ?? 0) + f.value);
  }
  return totals;
}

const sumOfCompanies = (group: string) =>
  [SIE_MBAB, SIE_MBR].reduce((sum, file) => sum + ledgerGroupTotal(file, group, MONTH), 0);

test("the pack: read without a mapping, customers asked once, stray months left out", async ({
  page,
}) => {
  await openUploadPage(page);
  await addFiles(page, [
    fixtureFile(RECONCILIATION),
    fixtureFile(SICK_LEAVE),
    fixtureFile(INVOICES),
    sieFile(SIE_MBAB),
    sieFile(SIE_MBR),
  ]);

  // One sheet of the reconciliation feeds two datasets: two cards, each naming its template.
  // Its Nyförsäljning sheet and Workbuster's Bokföringsorder sheet get no card.
  const cards = page.getByTestId("queue-card");
  await expect(cards.and(page.locator('[data-status="ready"]'))).toHaveCount(6, SLOW);
  await expect(cards).toHaveCount(6);
  const reconciliation = queueCard(page, RECONCILIATION);
  await expect(reconciliation.filter({ hasText: HOURS_TEMPLATE })).toHaveCount(1);
  await expect(reconciliation.filter({ hasText: BILLING_TEMPLATE })).toHaveCount(1);
  await expect(queueCard(page, SIE_MBAB)).toContainText("MB AB (från organisationsnumret)");
  await expect(queueCard(page, SIE_MBR)).toContainText("MB Restart (från organisationsnumret)");
  await expect(page.getByTestId("map-button")).toHaveCount(0);
  await expect(page.getByTestId("queue-counts")).toHaveText(
    `${formatNumber(6)} filer · ${formatNumber(6)} klara att granska`,
  );

  await page.getByTestId("review-all-button").click();
  await expect(page.getByRole("heading", { level: 2, name: "Granska alla" })).toBeVisible();
  await expect(page.getByTestId("review-panel")).toHaveCount(6);
  const hours = reviewPanel(page, RECONCILIATION).filter({ hasText: HOURS_TEMPLATE });
  const billing = reviewPanel(page, RECONCILIATION).filter({ hasText: BILLING_TEMPLATE });
  const sick = reviewPanel(page, SICK_LEAVE);
  const invoices = reviewPanel(page, INVOICES);
  const mbab = reviewPanel(page, SIE_MBAB);
  const mbr = reviewPanel(page, SIE_MBR);

  await test.step("new customers: added once, the workplaces matched to their customer", async () => {
    const customers = new Set(RECONCILED.map((f) => f.dims.kund));
    await expectPhase(hours, "values");
    await expect(hours.getByTestId("unknown-values")).toContainText(
      `Kund (${formatNumber(customers.size)} nya)`,
    );
    await hours.getByRole("button", { name: "Lägg till alla som nya" }).click();
    // The billing card reads the same customers and takes the decision over.
    await expectPhase(hours, "ready");
    await expectPhase(billing, "ready");

    // The sick-leave report still asks about the two workplaces no other file names.
    await expectPhase(sick, "values");
    const unknown = sick.getByTestId("unknown-values");
    await expect(unknown).toContainText(
      `Kund (${formatNumber(Object.keys(WORKPLACE_OF).length)} nya)`,
    );
    await expect(unknown.getByTestId("unknown-values-hint")).toContainText("Samma som…");
    for (const [workplace, customer] of Object.entries(WORKPLACE_OF)) {
      await sick.getByLabel(`${workplace} är samma som`).selectOption({ label: customer });
    }
    await expectPhase(sick, "ready");
  });

  await test.step("the invoices' stray months are left out by default", async () => {
    await expectPhase(invoices, "ready");
    const guard = invoices.getByTestId("month-guard");
    await expect(guard).toContainText(
      `${formatNumber(2)} månader lämnas utanför om du inte väljer annat.`,
    );
    const labelOf = (month: string) =>
      guard.locator("label").filter({ has: page.getByTestId(`include-month-${month}`) });
    for (const month of STRAY_MONTHS) {
      await expect(invoices.getByTestId(`include-month-${month}`)).not.toBeChecked();
      await expect(labelOf(month)).toContainText("enstaka rader utanför filens huvudperiod");
      await expect(labelOf(month)).toContainText("Tas inte med.");
      await expect(comparisonRow(invoices, "af_intakt", month)).toHaveCount(0);
    }

    // "Ta med" takes a guarded month back in, and unticking leaves it out again.
    const include = invoices.getByTestId("include-month-2024-05");
    await include.check();
    await expect(comparisonRow(invoices, "af_intakt", "2024-05")).toHaveCount(1, SLOW);
    await expectPhase(invoices, "ready");
    await expect(labelOf("2024-05")).toContainText("Tas med.");
    await include.uncheck();
    await expect(comparisonRow(invoices, "af_intakt", "2024-05")).toHaveCount(0, SLOW);
    await expectPhase(invoices, "ready");
    await expect(labelOf("2024-05")).toContainText("Tas inte med.");
  });

  await test.step("every review matches the truth", async () => {
    const main = monthsOf(RECONCILED);
    expect(main).toContain("2024-04");
    for (const month of main) {
      await expectReviewValue(hours, "timmar", month, total(RECONCILED, "timmar", month));
      for (const metric of ["fakturerat_ip", "lonekostnad", "konsultkostnad"]) {
        await expectReviewValue(billing, metric, month, total(RECONCILED, metric, month));
      }
    }
    for (const month of monthsOf(SICK)) {
      for (const metric of ["sjuktimmar", "sjukpass"]) {
        await expectReviewValue(sick, metric, month, total(SICK, metric, month));
      }
    }
    for (const month of INVOICE_MONTHS) {
      for (const metric of ["af_intakt", "fakturerade_deltagare"]) {
        await expectReviewValue(invoices, metric, month, total(INVOICED, metric, month));
      }
    }

    await expectPhase(mbab, "ready");
    await expectPhase(mbr, "ready");
    for (const [panel, file] of [
      [mbab, SIE_MBAB],
      [mbr, SIE_MBR],
    ] as const) {
      const checks = panel.getByTestId("sie-checks");
      await expect(checks).toContainText("Stämmer");
      await expect(checks.getByRole("row", { name: /Hittills i år/ })).toContainText(
        formatAmount(sieTruth(file).years["0"]!.resultYtd),
      );
      await expect(panel.getByTestId("sie-warnings")).toContainText(
        "Mars 2024 saknas i filen (saldon t.o.m. 29 feb 2024) – exportera om när mars är bokförd.",
      );
    }
    // The closed previous year: its result leaves out the closing entry, so it is not zero.
    const previous = Object.values(sieTruth(SIE_MBAB).years["-1"]!.resultPerMonth).reduce(
      (sum, v) => sum + v,
      0,
    );
    expect(previous).not.toBe(0);
    await expect(mbab.getByTestId("sie-warnings")).toContainText(
      "Årets resultat (konto 8999) för 2023 är bokslutsposten och räknas inte i resultatet.",
    );
    await expect(
      mbab.getByTestId("sie-previous-year").getByRole("row", { name: /Helår/ }),
    ).toContainText(formatAmount(previous));
  });

  await page.getByTestId("publish-all-button").click();
  await expect(page.getByRole("status").filter({ hasText: "publicerade" })).toHaveText(
    `${formatNumber(6)} filer publicerade.`,
    SLOW,
  );
  const main = monthsOf(RECONCILED);
  await expect(hours.getByTestId("published-summary")).toHaveText(published(1, main));
  await expect(billing.getByTestId("published-summary")).toHaveText(published(3, main));
  await expect(sick.getByTestId("published-summary")).toHaveText(published(2, monthsOf(SICK)));
  await expect(invoices.getByTestId("published-summary")).toHaveText(published(2, INVOICE_MONTHS));
  await expect(mbab.getByTestId("published-summary")).toContainText("MB AB");
  await expect(mbr.getByTestId("published-summary")).toContainText("MB Restart");

  await page.getByTestId("back-button").click();
  await expect(cards.and(page.locator('[data-status="published"]'))).toHaveCount(6);
});

test("the overview shows the pack's February", async ({ page }) => {
  const reconciled = (metric: string) => total(RECONCILED, metric, MONTH);
  const billed = reconciled("fakturerat_ip");
  const cost = reconciled("konsultkostnad");
  const hours = reconciled("timmar");
  const sickHours = total(SICK, "sjuktimmar", MONTH);
  const result = sumOfCompanies("resultat");
  const revenue = sumOfCompanies("intakter");
  const expected: Record<string, [string, number]> = {
    resultat: ["resultat", result],
    intakter: ["intakter", revenue],
    "af-intakt": ["af_intakt", total(INVOICED, "af_intakt", MONTH)],
    "fakturerade-deltagare": [
      "fakturerade_deltagare",
      total(INVOICED, "fakturerade_deltagare", MONTH),
    ],
    timmar: ["timmar", hours],
    tb1: ["tb1", billed - cost],
    resultatmarginal: ["resultatmarginal", (result / revenue) * 100],
    "tb-marginal": ["tb_marginal", ((billed - cost) / billed) * 100],
    faktor: ["faktor", billed / reconciled("lonekostnad")],
    sjukfranvaro: ["sjukfranvaro", (sickHours / (hours + sickHours)) * 100],
  };

  await page.goto(`/?manad=${MONTH}`);
  await expect(page.getByRole("heading", { level: 1, name: "Översikt" })).toBeVisible();
  await expect(page.getByTestId("filter-month")).toContainText("Februari 2024");
  for (const [widget, [metric, value]] of Object.entries(expected)) {
    await expect(page.getByTestId(`widget-${widget}`), metricName(metric)).toContainText(
      kpiText(metric, value),
    );
  }
  // Both companies, month by month: February, and December 2023 without its closing entry.
  const byCompany = page.getByTestId("widget-resultat-per-bolag").getByRole("table");
  const companyCells = (month: string) =>
    byCompany
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: formatMonthShort(month), exact: true }) })
      .getByRole("cell");
  await expect(companyCells(MONTH)).toHaveText([
    reviewText("resultat", ledgerGroupTotal(SIE_MBAB, "resultat", MONTH)),
    reviewText("resultat", ledgerGroupTotal(SIE_MBR, "resultat", MONTH)),
  ]);
  const december = ledgerGroupTotal(SIE_MBAB, "resultat", "2023-12");
  expect(december).toBeCloseTo(sieTruth(SIE_MBAB).years["-1"]!.resultPerMonth["2023-12"]!, 2);
  await expect(companyCells("2023-12").first()).toHaveText(reviewText("resultat", december));
  await expect(
    page.getByTestId("widget-resultat-per-kostnadsstalle").getByRole("rowheader"),
  ).not.toHaveCount(0);
});

/** The pivot cell of a metric in a row, as its first line shows it (a delta may follow). */
async function pivotCell(page: Page, row: Locator, metric: string): Promise<Locator> {
  // Right-aligned headers start with their sort arrow, so a name is looked for anywhere.
  const headers = await page.getByTestId("pivot").locator("thead th").allTextContents();
  const column = headers.findIndex((h) => h.includes(metricName(metric)));
  expect(column, `${metricName(metric)} column`).toBeGreaterThan(0);
  return row.locator("th, td").nth(column).locator("span > span").first();
}

/** Opens Utforska on the pack's month and picks a preset: its metrics by its breakdown. */
async function openPreset(page: Page, id: string) {
  const preset = EXPLORE_PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`No preset ${id}`);
  await page.goto(`/utforska?manad=${MONTH}`);
  await page.getByTestId(`preset-${id}`).click();
  const params = () => new URL(page.url()).searchParams;
  await expect.poll(() => params().get("matt")).toBe(preset.metrics.join(","));
  expect(params().get("grupp")).toBe(preset.groupBy);
  expect(params().get("manad")).toBe(MONTH);
  await expect(page.getByTestId("pivot-row").first()).toBeVisible();
  return page.getByTestId("pivot-row");
}

/** Each row's cells against the expected values; a value left out is not checked. */
async function expectPivot(
  page: Page,
  rows: Locator,
  expected: Map<string, [string, number | undefined][]>,
) {
  await expect(rows).toHaveCount(expected.size);
  for (const [label, cells] of expected) {
    const row = rows.filter({ has: page.getByText(label, { exact: true }) });
    await expect(row, label).toHaveCount(1);
    for (const [metric, value] of cells) {
      if (value === undefined) continue;
      await expect(await pivotCell(page, row, metric), `${label}: ${metric}`).toHaveText(
        reviewText(metric, value),
      );
    }
  }
}

test("Utforska: the pack's presets", async ({ page }) => {
  await test.step("Bemanning per kund", async () => {
    const rows = await openPreset(page, "bemanning-kund");
    const hours = monthTotalsBy(RECONCILED, "timmar", "kund");
    const billed = monthTotalsBy(RECONCILED, "fakturerat_ip", "kund");
    const cost = monthTotalsBy(RECONCILED, "konsultkostnad", "kund");
    const customers = [...new Set([...hours.keys(), ...billed.keys()])];
    await expectPivot(
      page,
      rows,
      new Map(
        customers.map((c) => [
          c,
          [
            ["timmar", hours.get(c)],
            ["fakturerat_ip", billed.get(c)],
            ["tb1", (billed.get(c) ?? 0) - (cost.get(c) ?? 0)],
          ],
        ]),
      ),
    );
  });

  await test.step("Sjukfrånvaro per kund, the workplaces under their customer", async () => {
    const rows = await openPreset(page, "sjuk-kund");
    const hours = monthTotalsBy(SICK, "sjuktimmar", "kund");
    const shifts = monthTotalsBy(SICK, "sjukpass", "kund");
    const consultants = new Map<string, Set<string>>();
    for (const f of SICK) {
      if (f.metricKey !== "sjuktimmar" || f.month !== MONTH) continue;
      const raw = f.dims.kund ?? "";
      const customer = WORKPLACE_OF[raw as keyof typeof WORKPLACE_OF] ?? raw;
      consultants.set(customer, (consultants.get(customer) ?? new Set()).add(f.dims.konsult ?? ""));
    }
    expect(hours.has("Kundbolag Beta AB")).toBe(true);
    await expectPivot(
      page,
      rows,
      new Map(
        [...hours.keys()].map((c) => [
          c,
          [
            ["sjuktimmar", hours.get(c)],
            ["sjukpass", shifts.get(c)],
            ["sjuka_konsulter", consultants.get(c)?.size],
          ],
        ]),
      ),
    );
  });

  await test.step("AF-ersättning per verksamhet", async () => {
    const rows = await openPreset(page, "af-fakturor-verksamhet");
    const amounts = monthTotalsBy(INVOICED, "af_intakt", "verksamhet");
    const participants = monthTotalsBy(INVOICED, "fakturerade_deltagare", "verksamhet");
    await expectPivot(
      page,
      rows,
      new Map(
        [...amounts].map(([verksamhet, amount]) => [
          verksamhet,
          [
            ["af_intakt", amount],
            ["fakturerade_deltagare", participants.get(verksamhet) ?? 0],
          ],
        ]),
      ),
    );
  });
});

test("no consultant, coach or participant from the pack is stored or shown", async ({ page }) => {
  const { names, references } = monthlyPackPersonalValues();
  // The files hold people, so a leak would have something to show.
  expect(names.length).toBeGreaterThan(0);
  expect(references.length).toBeGreaterThan(0);
  // A reference is a run of digits: only a whole run counts, not part of a longer number.
  const shownReference = (text: string) =>
    references.filter((ref) =>
      new RegExp(`(?<![\\dA-Za-z])${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d])`).test(
        text,
      ),
    );

  await test.step("the catalog stores no name or reference", async () => {
    const admin = createE2eAdminClient(resolveLocalSupabase());
    const labels: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin
        .from("dimension_values")
        .select("code, label")
        .order("id")
        .range(from, from + 999);
      if (error) throw new Error(`Could not read dimension values (${error.code}).`);
      labels.push(...data.flatMap((v) => [v.code, v.label]));
      if (data.length < 1000) break;
    }
    const aliases: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin
        .from("dimension_aliases")
        .select("alias_norm")
        .order("alias_norm")
        .range(from, from + 999);
      if (error) throw new Error(`Could not read aliases (${error.code}).`);
      aliases.push(...data.map((a) => a.alias_norm));
      if (data.length < 1000) break;
    }
    const stored = [...labels, ...aliases].map((s) => s.toLocaleLowerCase("sv-SE"));
    const leaked = [...names, ...references].filter((value) => {
      const v = value.toLocaleLowerCase("sv-SE");
      return stored.some((s) => s === v || s.includes(v));
    });
    expect(leaked, "names or references in dimension values or aliases").toEqual([]);
  });

  const pages = [
    `/?manad=${MONTH}`,
    `/utforska?matt=af_intakt,fakturerade_deltagare&grupp=niva&manad=${MONTH}`,
    `/utforska?matt=af_intakt&grupp=underleverantor&manad=${MONTH}`,
    `/utforska?matt=sjuktimmar,sjukpass,sjuka_konsulter&grupp=kund&manad=${MONTH}`,
    `/utforska?matt=sjuktimmar&grupp=franvarotyp&manad=${MONTH}`,
    "/ladda-upp/historik",
    "/installningar/dimensioner/kund",
    "/installningar/dimensioner/niva",
    "/installningar/dimensioner/underleverantor",
  ];
  for (const path of pages) {
    await test.step(path, async () => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      const html = await page.content();
      expect(
        names.filter((name) => html.includes(name)),
        `${path}: names`,
      ).toEqual([]);
      const text = [
        await page.locator("body").innerText(),
        ...(await page.locator("script").allTextContents()),
      ].join("\n");
      expect(shownReference(text), `${path}: participant references`).toEqual([]);
    });
  }
});
