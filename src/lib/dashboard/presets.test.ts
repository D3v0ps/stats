import { describe, expect, it } from "vitest";
import { CATALOG_DATASETS, CATALOG_METRICS } from "@/lib/contracts/catalog";
import { catalogDefinitions } from "@/lib/metrics";
import { MAX_METRICS, parseExploreState } from "./explore-state";
import { EXPLORE_PRESETS, availablePresets } from "./presets";

describe("EXPLORE_PRESETS", () => {
  it("have distinct ids and only catalog metrics", () => {
    expect(new Set(EXPLORE_PRESETS.map((p) => p.id)).size).toBe(EXPLORE_PRESETS.length);
    expect(availablePresets(catalogDefinitions())).toEqual(EXPLORE_PRESETS);
  });

  it.each(EXPLORE_PRESETS.map((p) => [p.id, p] as const))(
    "%s fits Utforska whole",
    (_id, preset) => {
      // Utforska keeps the first MAX_METRICS metrics of a link and drops the rest unseen.
      expect(preset.metrics.length).toBeLessThanOrEqual(MAX_METRICS);
      expect(parseExploreState({ matt: preset.metrics.join(",") }).metrics).toEqual(preset.metrics);
    },
  );

  it.each(EXPLORE_PRESETS.map((p) => [p.id, p] as const))(
    "%s groups each table metric by a dimension its dataset carries",
    (_id, preset) => {
      for (const key of preset.metrics) {
        const metric = CATALOG_METRICS.find((m) => m.key === key)!;
        if (preset.groupBy === "bolag" || metric.datasetKey === null) continue;
        const dataset = CATALOG_DATASETS.find((d) => d.key === metric.datasetKey)!;
        expect(dataset.dimensions, key).toContain(preset.groupBy);
      }
    },
  );
});
