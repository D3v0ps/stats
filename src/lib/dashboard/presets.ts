// Ready-made Utforska views: several metrics side by side for one breakdown, e.g. per kund:
// timmar, fakturerat, TB1, TB-marginal, faktor and timpris. Utforska shows at most
// MAX_METRICS side by side, so a preset holds no more.
import type { MetricDefinition } from "@/lib/contracts/metric-query";

export interface ExplorePreset {
  id: string;
  label: string;
  metrics: string[];
  groupBy: string;
}

export const EXPLORE_PRESETS: readonly ExplorePreset[] = [
  {
    id: "bemanning-kund",
    label: "Bemanning per kund",
    metrics: ["timmar", "fakturerat_ip", "tb1", "tb_marginal", "faktor", "timpris"],
    groupBy: "kund",
  },
  {
    id: "af-fakturor-verksamhet",
    label: "AF-ersättning per verksamhet",
    metrics: ["af_intakt", "fakturerade_deltagare"],
    groupBy: "verksamhet",
  },
  {
    id: "af-niva",
    label: "AF-ersättning per nivå",
    metrics: ["af_intakt", "fakturerade_deltagare"],
    groupBy: "niva",
  },
  {
    id: "sjuk-kund",
    label: "Sjukfrånvaro per kund",
    metrics: ["sjuktimmar", "sjukpass", "sjuka_konsulter"],
    groupBy: "kund",
  },
  {
    id: "ekonomi-kostnadsstalle",
    label: "Resultat per kostnadsställe",
    metrics: ["intakter", "kostnader", "rorelseresultat", "resultat"],
    groupBy: "kostnadsstalle",
  },
  {
    id: "ekonomi-bolag",
    label: "Resultaträkning per bolag",
    metrics: ["intakter", "kostnader", "resultat", "resultatmarginal"],
    groupBy: "bolag",
  },
  {
    id: "af-verksamhet",
    label: "AF-program per verksamhet",
    metrics: ["aktiva_deltagare", "nya_deltagare", "resultatandel", "avbrott_deltagare"],
    groupBy: "verksamhet",
  },
  {
    id: "fakturerat-bokfort",
    label: "Fakturerat per kund mot bokfört",
    metrics: ["fakturerat_kund"],
    groupBy: "kund",
  },
];

/** Presets restricted to metrics that exist; presets left without metrics are dropped. */
export function availablePresets(defs: readonly MetricDefinition[]): ExplorePreset[] {
  const keys = new Set(defs.map((d) => d.key));
  return EXPLORE_PRESETS.map((p) => ({
    ...p,
    metrics: p.metrics.filter((k) => keys.has(k)),
  })).filter((p) => p.metrics.length > 0);
}
