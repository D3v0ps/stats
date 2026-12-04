// The report a new file most likely is, from its normalized headers, so the mapping view can
// start with the dataset picked (the user can still change it). Only header shapes that name
// their report unambiguously; anything else starts without a dataset as before.

type Rule = { datasetKey: string; needs: RegExp[] };

const RULES: Rule[] = [
  // Workbuster's invoice export: participant reference and invoiced amounts.
  { datasetKey: "wb_ordrar", needs: [/genomförandereferens/u, /^fakturerat belopp/u] },
  // Invoiced amount next to salary: Intelliplan's billing basis or the Månadsavstämning.
  {
    datasetKey: "ip_fakturering",
    needs: [
      /^(?:inkomst|intäkt|intäkter|fakturerat|fakturerat belopp)$/u,
      /^(?:lön|lönekostnad)$/u,
    ],
  },
  // Sick leave and other absence. "Orsak" alone also heads interruption reasons in
  // participant lists, so it is not enough.
  { datasetKey: "ip_franvaro", needs: [/frånvaro|sjuk/u] },
];

export function suggestDataset(signature: readonly string[]): string | null {
  const rule = RULES.find((r) => r.needs.every((re) => signature.some((h) => re.test(h))));
  return rule?.datasetKey ?? null;
}
