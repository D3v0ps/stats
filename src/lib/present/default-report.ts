// The standard board report: one message per slide, the numbers the board asks about
// every month. Created from /rapporter ("Skapa standardrapport") and editable afterwards.
// Only metrics the monthly file pack feeds (like the start dashboard), so the first month
// has no empty slides. Never groups or filters by a personal dimension (konsult).
import type { z } from "zod";
import {
  ReportTemplateSpecSchema,
  type ReportTemplateSpec,
  type SlideSpecSchema,
} from "@/lib/contracts/slides";

export const DEFAULT_REPORT_NAME = "Styrelserapport";

type SlideInput = z.input<typeof SlideSpecSchema>;

const DEFAULT_SLIDES: SlideInput[] = [
  {
    id: "resultat-per-bolag",
    viz: "stacked_company",
    metricKey: "resultat",
    grain: "month",
    company: "ALL",
    compare: "prev_period",
    notes:
      "Resultat per månad de senaste tolv månaderna, staplat per bolag. Summa bolag är inte eliminerat.",
  },
  {
    id: "resultat-ytd-budget",
    viz: "kpi",
    metricKey: "resultat",
    grain: "ytd",
    company: "ALL",
    compare: "budget",
    notes: "Resultat hittills i år mot budget för samma månader.",
  },
  {
    id: "intakter-per-manad",
    viz: "line",
    metricKey: "intakter",
    grain: "month",
    company: "ALL",
    compare: "prev_year",
    notes: "Intäkter per månad. Den streckade linjen är samma månader i fjol.",
  },
  {
    id: "af-intakt",
    viz: "kpi",
    metricKey: "af_intakt",
    grain: "month",
    company: "ALL",
    compare: "prev_period",
    notes: "Ersättning från Arbetsförmedlingen enligt Workbusters fakturor för månaden.",
  },
  {
    id: "af-intakt-per-verksamhet",
    viz: "bar",
    metricKey: "af_intakt",
    grain: "month",
    company: "ALL",
    groupBy: "verksamhet",
    compare: "prev_period",
    notes: "AF-ersättning per verksamhet jämfört med föregående månad.",
  },
  {
    id: "fakturerade-deltagare",
    viz: "kpi",
    metricKey: "fakturerade_deltagare",
    grain: "month",
    company: "ALL",
    compare: "prev_period",
    notes: "Unika deltagare som fakturerats Arbetsförmedlingen för månaden.",
  },
  {
    id: "fakturerade-timmar",
    viz: "kpi",
    metricKey: "timmar",
    grain: "month",
    company: "ALL",
    compare: "prev_period",
    notes: "Attesterade och exporterade timmar i bemanningen.",
  },
  {
    id: "timmar-per-kund",
    viz: "toplist",
    metricKey: "timmar",
    grain: "month",
    company: "ALL",
    groupBy: "kund",
    compare: "prev_period",
    topN: 8,
    notes: "De största kunderna räknat i fakturerade timmar.",
  },
  {
    id: "tb1",
    viz: "kpi",
    metricKey: "tb1",
    grain: "month",
    company: "ALL",
    compare: "prev_period",
    notes:
      "Täckningsbidrag i bemanningen: fakturerat minus konsultkostnad enligt månadsavstämningen.",
  },
];

/** The default report template, validated with the shared schema. */
export function defaultReportSpec(name: string = DEFAULT_REPORT_NAME): ReportTemplateSpec {
  return ReportTemplateSpecSchema.parse({ name, slides: DEFAULT_SLIDES });
}
