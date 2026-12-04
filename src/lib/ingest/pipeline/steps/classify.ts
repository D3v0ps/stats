import type { ClassifyOperator } from "@/lib/contracts";
import { normalizeValue } from "@/lib/core/normalize";
import { valueText, type CellValue } from "../../working";
import type { StepFn } from "../types";
import { badNewColumns, done, missingColumns, nextHeaders, skip, withHeaders } from "../util";

/** Whitespace runs (tabs, line breaks, no-break spaces) as one space, trimmed. */
const squash = (s: string): string => s.normalize("NFC").replace(/\s+/gu, " ").trim();

function matches(operator: ClassifyOperator, text: string, value: string): boolean {
  switch (operator) {
    case "contains":
      return text.includes(value);
    case "starts_with":
      return text.startsWith(value);
    case "ends_with":
      return text.endsWith(value);
    case "equals":
      return text === value;
  }
}

/**
 * Sort a column's values into categories ("Kategorisera"), e.g. 110 Workbuster project
 * names into ROM2/KVL/KROM. The first matching rule wins. With otherwise "empty" the step
 * doubles as a whitelist: a later filter on empty cells removes everything unmatched.
 */
export const classify: StepFn<"classify"> = (table, step, _ctx, index) => {
  const missing = missingColumns(table, [step.column], index, step.op);
  if (missing.length) return skip(table, missing);
  const inPlace = step.into === step.column;
  if (!inPlace) {
    const bad = badNewColumns(table, [step.into], index, step.op);
    if (bad.length) return skip(table, bad);
  }

  const key = (step.caseSensitive ?? false) ? squash : normalizeValue;
  const rules = step.rules.map((r) => ({
    operator: r.operator,
    value: key(r.value),
    label: squash(r.label),
  }));
  const categorize = (v: CellValue | undefined): CellValue => {
    const text = key(valueText(v));
    const rule = text === "" ? undefined : rules.find((r) => matches(r.operator, text, r.value));
    if (rule) return rule.label;
    return step.otherwise === "empty" ? null : (v ?? null);
  };

  const columns = inPlace
    ? table.columns
    : table.columns.flatMap((c) => (c === step.column ? [c, step.into] : [c]));
  const rows = table.rows.map((row) => ({
    sourceRow: row.sourceRow,
    values: { ...row.values, [step.into]: categorize(row.values[step.column]) },
  }));
  const headers = inPlace ? table.headers : nextHeaders(table, [], [step.into]);
  return done(withHeaders(columns, rows, headers));
};
