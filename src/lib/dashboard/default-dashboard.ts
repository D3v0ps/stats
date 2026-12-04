// The start dashboard (Översikt) shipped in code. A default dashboard saved in the database
// (getDefaultDashboard) wins; this one is used until then and whenever the saved spec is invalid.
import {
  DashboardSpecSchema,
  type DashboardSpec,
  type WidgetSpec,
} from "@/lib/contracts/dashboard";
import type { z } from "zod";

type WidgetInput = z.input<typeof DashboardSpecSchema>["widgets"][number];

const kpi = (id: string, metricKey: string, x: number, y: number, w: number): WidgetInput => ({
  id,
  viz: "kpi",
  metricKey,
  layout: { x, y, w, h: 1 },
});

/** Widgets shown only when the window has a budget (hidden instead of an empty chart). */
export const BUDGET_ONLY_WIDGET_IDS: ReadonlySet<string> = new Set(["intakter-mot-budget"]);

/**
 * Every widget reads a metric the monthly file pack feeds: the two companies' SIE files, the
 * Bemanning reconciliation, Intelliplan's sick-leave report and Workbuster's invoices (see
 * src/lib/import-ui/builtin-templates.ts), or a formula over them.
 */
export const DEFAULT_DASHBOARD: DashboardSpec = DashboardSpecSchema.parse({
  name: "Översikt",
  widgets: [
    // Top KPI row: the money first (wide).
    kpi("resultat", "resultat", 0, 0, 6),
    kpi("intakter", "intakter", 6, 0, 6),
    // Second row: what Arbetsförmedlingen paid for and what Bemanning delivered.
    kpi("af-intakt", "af_intakt", 0, 1, 3),
    kpi("fakturerade-deltagare", "fakturerade_deltagare", 3, 1, 3),
    kpi("timmar", "timmar", 6, 1, 3),
    kpi("tb1", "tb1", 9, 1, 3),
    // Third row: margins and quality.
    kpi("resultatmarginal", "resultatmarginal", 0, 2, 3),
    kpi("tb-marginal", "tb_marginal", 3, 2, 3),
    kpi("faktor", "faktor", 6, 2, 3),
    kpi("sjukfranvaro", "sjukfranvaro", 9, 2, 3),
    // Bento grid.
    {
      id: "resultat-per-manad",
      title: "Resultat per månad",
      viz: "line",
      metricKey: "resultat",
      layout: { x: 0, y: 3, w: 8, h: 4 },
    },
    {
      id: "resultat-per-bolag",
      title: "Resultat per bolag",
      viz: "stacked_company",
      metricKey: "resultat",
      layout: { x: 8, y: 3, w: 4, h: 4 },
    },
    {
      id: "resultat-per-kostnadsstalle",
      title: "Resultat per kostnadsställe",
      viz: "bar",
      metricKey: "resultat",
      groupBy: "kostnadsstalle",
      layout: { x: 0, y: 7, w: 4, h: 4 },
    },
    {
      id: "af-intakt-per-verksamhet",
      title: "AF-ersättning per verksamhet",
      viz: "bar",
      metricKey: "af_intakt",
      groupBy: "verksamhet",
      layout: { x: 4, y: 7, w: 4, h: 4 },
    },
    {
      id: "timmar-per-kund",
      title: "Timmar per kund",
      viz: "toplist",
      metricKey: "timmar",
      groupBy: "kund",
      topN: 8,
      layout: { x: 8, y: 7, w: 4, h: 4 },
    },
    {
      id: "intakter-mot-budget",
      title: "Intäkter mot budget",
      viz: "bar",
      metricKey: "intakter",
      layout: { x: 0, y: 11, w: 12, h: 4 },
    },
  ] satisfies WidgetInput[],
});

/** The saved default dashboard when it parses and has widgets, else the code default. */
export function chooseDashboard(saved: { spec: unknown } | null | undefined): DashboardSpec {
  if (!saved) return DEFAULT_DASHBOARD;
  const parsed = DashboardSpecSchema.safeParse(saved.spec);
  return parsed.success && parsed.data.widgets.length > 0 ? parsed.data : DEFAULT_DASHBOARD;
}

/** Widgets in reading order (row, then column). */
export function orderedWidgets(spec: DashboardSpec): WidgetSpec[] {
  return [...spec.widgets].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
}
