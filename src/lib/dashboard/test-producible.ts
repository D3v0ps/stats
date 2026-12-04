// What the monthly file pack can produce, for the tests of the start dashboard and the
// standard board report (not a test file itself): SIE ledger metrics, the measures and
// counters of the built-in templates, distinct counts over a dimension those templates write,
// and formulas over such metrics. Neither default may show a metric the four files never feed.
import { CATALOG_METRICS } from "@/lib/contracts/catalog";
import { BUILTIN_TEMPLATES } from "@/lib/import-ui/builtin-templates";
import { parseFormula, referencedKeys } from "@/lib/metrics/formula";

const BY_KEY = new Map(CATALOG_METRICS.map((m) => [m.key, m]));

/** Metric key -> the dimensions the built-in templates write with it. */
const FED = (() => {
  const fed = new Map<string, Set<string>>();
  for (const t of BUILTIN_TEMPLATES) {
    if (t.config.kind !== "table") continue;
    const dims = t.config.columns.flatMap((c) => (c.dimensionKey ? [c.dimensionKey] : []));
    const metrics = [
      ...t.config.columns.flatMap((c) =>
        c.usage === "measure" && c.metricKey ? [c.metricKey] : [],
      ),
      ...t.config.counters.map((c) => c.metricKey),
    ];
    for (const key of metrics) fed.set(key, new Set([...(fed.get(key) ?? []), ...dims]));
  }
  return fed;
})();

export function producible(key: string, seen: readonly string[] = []): boolean {
  const m = BY_KEY.get(key);
  if (!m || seen.includes(key)) return false;
  if (m.kind === "ledger") return true;
  if (m.kind === "formula") {
    const operands = referencedKeys(parseFormula(m.formula ?? ""));
    return operands.length > 0 && operands.every((k) => producible(k, [...seen, key]));
  }
  if (m.kind === "distinct") {
    return Boolean(m.distinctDimension && FED.get(m.baseMetricKey ?? "")?.has(m.distinctDimension));
  }
  return FED.has(key);
}

/** A breakdown the pack fills: ledger by kostnadsställe, the rest by a dimension it writes. */
export function producibleBreakdown(metricKey: string, groupBy: string): boolean {
  const m = BY_KEY.get(metricKey);
  if (!m || !producible(metricKey)) return false;
  if (m.kind === "ledger") return groupBy === "kostnadsstalle";
  return FED.get(metricKey)?.has(groupBy) ?? false;
}
