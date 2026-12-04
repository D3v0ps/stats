import { describe, expect, it } from "vitest";
import { ImportTemplateSchema } from "@/lib/contracts";
import { CATALOG_DATASETS, CATALOG_METRICS } from "@/lib/contracts/catalog";
import { BUILTIN_TEMPLATES } from "./builtin-templates";

describe("BUILTIN_TEMPLATES", () => {
  it("have fixed, distinct ids and names", () => {
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.id)).size).toBe(BUILTIN_TEMPLATES.length);
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.name)).size).toBe(BUILTIN_TEMPLATES.length);
    for (const t of BUILTIN_TEMPLATES) {
      expect(t.id).toMatch(/^00000000-0000-4000-8000-0000000001\d\d$/);
    }
  });

  it.each(BUILTIN_TEMPLATES.map((t) => [t.name, t] as const))(
    "%s is written out as the schema reads it back",
    (_name, template) => {
      expect(ImportTemplateSchema.parse(template)).toEqual(template);
    },
  );

  it.each(BUILTIN_TEMPLATES.map((t) => [t.name, t] as const))(
    "%s feeds only its own dataset's metrics and dimensions",
    (_name, template) => {
      const dataset = CATALOG_DATASETS.find((d) => d.key === template.datasetKey)!;
      const metrics = CATALOG_METRICS.filter((m) => m.datasetKey === dataset.key);
      const config = template.config;
      if (config.kind !== "table") throw new Error("table templates expected");
      expect(config.company.kind).not.toBe("per_upload");
      expect(config.period.kind).toBe("column");
      for (const c of config.columns) {
        if (c.metricKey) expect(metrics.map((m) => m.key)).toContain(c.metricKey);
        if (c.dimensionKey) expect(dataset.dimensions).toContain(c.dimensionKey);
        if (c.personal) expect(c.keep).toBe(false);
      }
      for (const counter of config.counters) {
        const metric = metrics.find((m) => m.key === counter.metricKey);
        // A distinct count is a monthly state and is never summed over months.
        expect(metric?.kind).toBe(counter.kind === "count_distinct" ? "snapshot" : "sum");
      }
    },
  );
});
