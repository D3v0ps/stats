// The upload queue: one card per file (or per sheet when a workbook holds
// several known reports) moving through Läser… -> känd/ny/ändrad -> Klar att
// granska -> Publicerad. A pure reducer with explicit transitions; the page
// component performs the side effects (worker calls, server actions) and
// dispatches what happened.
import type {
  FileFormat,
  IngestResult,
  SignatureDiff,
  TemplateConfig,
  UploadChoices,
} from "@/lib/contracts";
import { formatDateSv } from "@/lib/core/format-sv";
import type { CompanySuggestion, PeriodSuggestion } from "@/lib/ingest/recognize";

export type ItemStatus =
  | "reading"
  | "running"
  | "needs_choices"
  | "new"
  | "drift"
  | "ready"
  | "published"
  | "duplicate"
  | "unsupported"
  | "error";

export interface TemplateRef {
  id: string;
  name: string;
  version: number;
  datasetKey: string;
  kind: TemplateConfig["kind"];
}

export interface ChoiceRequirements {
  month: boolean;
  company: boolean;
  asOfDate: boolean;
}

export interface Suggestions {
  period: PeriodSuggestion[];
  /** The file covers several months: no month is picked for the user. */
  severalMonths?: boolean;
  company: CompanySuggestion | null;
  asOfDate?: string;
}

export interface QueueItem {
  id: string;
  /** Key of the file in the ingest service (shared by sheets of one workbook). */
  fileId: string;
  fileName: string;
  fileSize: number;
  /** Set for every job of a workbook with several known sheets. */
  sheetName?: string;
  /** Another card reads the same sheet (with a template for another dataset). */
  sharedSheet?: boolean;
  /** The sheet the job reads (also when there is only one). */
  sourceSheet?: string;
  /** Normalized headers of that sheet (to recognize it again after a template is saved). */
  signature?: string[];
  /** 0-based header row chosen by hand in the mapping view. */
  headerRow?: number;
  status: ItemStatus;
  sha256?: string;
  format?: FileFormat;
  template?: TemplateRef;
  drift?: SignatureDiff;
  suggestions: Suggestions;
  choices: UploadChoices;
  requires: ChoiceRequirements;
  result?: IngestResult;
  message?: string;
  publishedAt?: string;
  summary?: string;
}

interface JobBase {
  sheetName: string;
  signature: string[];
  suggestions: Suggestions;
}

export type JobOutcome =
  | (JobBase & { kind: "known"; template: TemplateRef; requires: ChoiceRequirements })
  | (JobBase & { kind: "drift"; template: TemplateRef; diff: SignatureDiff })
  | (JobBase & { kind: "new"; note?: string });

export type QueueAction =
  | { type: "add"; items: QueueItem[] }
  | { type: "read"; id: string; sha256: string; format: FileFormat }
  | { type: "recognized"; id: string; jobs: JobOutcome[] }
  | { type: "sie_ready"; id: string; result: IngestResult }
  | { type: "duplicate"; id: string; publishedAt: string }
  | { type: "set_choices"; id: string; choices: UploadChoices }
  | {
      type: "template_saved";
      id: string;
      template: TemplateRef;
      requires: ChoiceRequirements;
      /** The mapping view's header row; omitted = detected (replaces an earlier choice). */
      headerRow?: number;
      /** The sheet the mapping view read, when the user picked another one. */
      sheetName?: string;
    }
  | { type: "run_done"; id: string; result: IngestResult }
  | { type: "failed"; id: string; message: string }
  | { type: "unsupported"; id: string; message: string }
  | { type: "published"; id: string; summary: string; publishedAt: string }
  | { type: "remove"; id: string };

export const NO_CHOICES: ChoiceRequirements = { month: false, company: false, asOfDate: false };

/** What the user must confirm per upload for a template. */
export function requiredChoices(config: TemplateConfig): ChoiceRequirements {
  if (config.kind === "sie") return NO_CHOICES;
  return {
    month: config.kind === "table" && config.period.kind === "per_upload",
    company: config.company.kind === "per_upload",
    asOfDate: config.kind === "cases",
  };
}

/**
 * Suggestions strong enough to pre-fill the chips (the user can always change them). A file
 * that covers several months gets no month: the whole file would be booked to it.
 */
export function autoChoices(requires: ChoiceRequirements, s: Suggestions): UploadChoices {
  const out: UploadChoices = {};
  const month = s.period[0];
  if (requires.month && month && month.confidence >= 0.5 && !s.severalMonths) {
    out.month = month.month;
  }
  if (requires.company && s.company && s.company.confidence >= 0.6) out.company = s.company.company;
  if (requires.asOfDate && s.asOfDate) out.asOfDate = s.asOfDate;
  return out;
}

export function missingChoices(
  item: Pick<QueueItem, "requires" | "choices">,
): (keyof ChoiceRequirements)[] {
  const out: (keyof ChoiceRequirements)[] = [];
  if (item.requires.month && !item.choices.month) out.push("month");
  if (item.requires.company && !item.choices.company) out.push("company");
  if (item.requires.asOfDate && !item.choices.asOfDate) out.push("asOfDate");
  return out;
}

const CHOICE_WORDS: Record<keyof ChoiceRequirements, string> = {
  month: "månad",
  company: "bolag",
  asOfDate: "exportdatum",
};

/** "Välj månad och bolag" */
export function missingChoicesText(item: Pick<QueueItem, "requires" | "choices">): string | null {
  const words = missingChoices(item).map((k) => CHOICE_WORDS[k]);
  if (words.length === 0) return null;
  const list =
    words.length === 1
      ? words[0]
      : `${words.slice(0, -1).join(", ")} och ${words[words.length - 1]}`;
  return `Välj ${list}`;
}

function update(
  state: QueueItem[],
  id: string,
  fn: (item: QueueItem) => QueueItem | null,
): QueueItem[] {
  let changed = false;
  const out: QueueItem[] = [];
  for (const item of state) {
    if (item.id !== id) {
      out.push(item);
      continue;
    }
    const next = fn(item);
    if (next !== item) changed = true;
    if (next) out.push(next);
  }
  return changed ? out : state;
}

const ACTIVE: ItemStatus[] = ["reading", "running"];

export function queueReducer(state: QueueItem[], action: QueueAction): QueueItem[] {
  switch (action.type) {
    case "add": {
      const ids = new Set(state.map((i) => i.id));
      const fresh = action.items.filter((i) => !ids.has(i.id));
      return fresh.length ? [...state, ...fresh] : state;
    }
    case "read":
      return update(state, action.id, (item) =>
        item.status === "reading"
          ? { ...item, sha256: action.sha256, format: action.format }
          : item,
      );
    case "recognized": {
      const index = state.findIndex((i) => i.id === action.id);
      const item = state[index];
      if (!item || item.status !== "reading" || action.jobs.length === 0) return state;
      const several = action.jobs.length > 1;
      const items = action.jobs.map((job, k): QueueItem => {
        const shared = action.jobs.some((j, i) => i !== k && j.sheetName === job.sheetName);
        const base: QueueItem = {
          ...item,
          id: k === 0 ? item.id : `${item.id}:${k}`,
          sourceSheet: job.sheetName,
          signature: job.signature,
          ...(several ? { sheetName: job.sheetName } : {}),
          ...(shared ? { sharedSheet: true } : {}),
          suggestions: job.suggestions,
        };
        if (job.kind === "known") {
          const choices = autoChoices(job.requires, job.suggestions);
          const next = { ...base, template: job.template, requires: job.requires, choices };
          return { ...next, status: missingChoices(next).length ? "needs_choices" : "running" };
        }
        if (job.kind === "drift")
          return { ...base, template: job.template, drift: job.diff, status: "drift" };
        return { ...base, status: "new", ...(job.note ? { message: job.note } : {}) };
      });
      return [...state.slice(0, index), ...items, ...state.slice(index + 1)];
    }
    case "sie_ready":
      return update(state, action.id, (item) =>
        item.status === "reading"
          ? action.result.companies.length === 0
            ? {
                ...item,
                status: "error",
                result: action.result,
                message:
                  "Bolaget kunde inte avgöras från organisationsnumret. Filen kan inte publiceras.",
              }
            : {
                ...item,
                status: "ready",
                result: action.result,
                choices: { company: action.result.companies[0] },
              }
          : item,
      );
    case "duplicate":
      return update(state, action.id, (item) =>
        item.status === "published"
          ? item
          : {
              ...item,
              status: "duplicate",
              publishedAt: action.publishedAt,
              message: duplicateMessage(action.publishedAt),
            },
      );
    case "set_choices":
      return update(state, action.id, (item) => {
        const choices = { ...item.choices, ...action.choices };
        if (
          !["needs_choices", "ready", "error", "running"].includes(item.status) ||
          !item.template
        ) {
          return { ...item, choices };
        }
        if (item.template.kind === "sie") return { ...item, choices };
        const next = { ...item, choices, message: undefined };
        return {
          ...next,
          status: missingChoices(next).length ? "needs_choices" : "running",
          result: undefined,
        };
      });
    case "template_saved":
      return update(state, action.id, (item) => {
        const next: QueueItem = {
          ...item,
          template: action.template,
          requires: action.requires,
          drift: undefined,
          message: undefined,
          result: undefined,
          ...(action.headerRow !== undefined ? { headerRow: action.headerRow } : {}),
          ...(action.sheetName !== undefined ? { sourceSheet: action.sheetName } : {}),
          // The card names its sheet when the file has several cards or another sheet was mapped.
          ...(action.sheetName !== undefined &&
          (item.sheetName !== undefined || action.sheetName !== item.sourceSheet)
            ? { sheetName: action.sheetName }
            : {}),
          choices: { ...autoChoices(action.requires, item.suggestions), ...item.choices },
        };
        if (action.headerRow === undefined) delete next.headerRow;
        return { ...next, status: missingChoices(next).length ? "needs_choices" : "running" };
      });
    case "run_done":
      return update(state, action.id, (item) =>
        item.status === "running"
          ? { ...item, status: "ready", result: action.result, message: undefined }
          : item,
      );
    case "failed":
      return update(state, action.id, (item) =>
        item.status === "published" ? item : { ...item, status: "error", message: action.message },
      );
    case "unsupported":
      return update(state, action.id, (item) => ({
        ...item,
        status: "unsupported",
        message: action.message,
      }));
    case "published":
      return update(state, action.id, (item) =>
        item.status === "ready"
          ? {
              ...item,
              status: "published",
              summary: action.summary,
              publishedAt: action.publishedAt,
            }
          : item,
      );
    case "remove":
      return update(state, action.id, (item) => (ACTIVE.includes(item.status) ? item : null));
  }
}

/**
 * What a card says about its sheet: "2026 " for a workbook with several cards, and
 * "2026  – Bemanning – timmar" when two cards read that sheet with different templates.
 */
export function sheetLabel(
  item: Pick<QueueItem, "sheetName" | "sharedSheet" | "template">,
): string | null {
  if (item.sheetName === undefined) return null;
  return item.sharedSheet && item.template
    ? `${item.sheetName} – ${item.template.name}`
    : item.sheetName;
}

export function duplicateMessage(publishedAt: string): string {
  return `Den här filen är redan uppladdad (publicerad ${formatDateSv(publishedAt)}).`;
}

export function statusLabel(item: Pick<QueueItem, "status" | "template">): string {
  switch (item.status) {
    case "reading":
      return "Läser…";
    case "running":
    case "needs_choices":
      return `Känd rapport: ${item.template?.name ?? ""}`;
    case "new":
      return "Ny rapporttyp – mappa";
    case "drift":
      return "Filen har ändrats – se skillnaden";
    case "ready":
      return "Klar att granska";
    case "published":
      return "Publicerad";
    case "duplicate":
      return "Redan uppladdad";
    case "unsupported":
      return "Stöds inte";
    case "error":
      return "Fel";
  }
}

export type StatusTone = "busy" | "attention" | "ready" | "done" | "muted" | "error";

export function statusTone(status: ItemStatus): StatusTone {
  switch (status) {
    case "reading":
    case "running":
      return "busy";
    case "needs_choices":
    case "new":
    case "drift":
      return "attention";
    case "ready":
      return "ready";
    case "published":
      return "done";
    case "duplicate":
    case "unsupported":
      return "muted";
    case "error":
      return "error";
  }
}

export interface QueueCounts {
  total: number;
  busy: number;
  needsAction: number;
  ready: number;
  published: number;
}

export function queueCounts(items: readonly QueueItem[]): QueueCounts {
  const tone = (t: StatusTone) => items.filter((i) => statusTone(i.status) === t).length;
  return {
    total: items.length,
    busy: tone("busy"),
    needsAction: tone("attention") + tone("error"),
    ready: tone("ready"),
    published: tone("done"),
  };
}

/** True while leaving the page would lose work (files being read or waiting for review). */
export function hasUnfinishedWork(items: readonly QueueItem[]): boolean {
  return items.some((i) =>
    ["reading", "running", "needs_choices", "new", "drift", "ready"].includes(i.status),
  );
}

export function templateRef(t: {
  id: string;
  name: string;
  version: number;
  datasetKey: string;
  config: { kind: TemplateConfig["kind"] };
}): TemplateRef {
  return {
    id: t.id,
    name: t.name,
    version: t.version,
    datasetKey: t.datasetKey,
    kind: t.config.kind,
  };
}

/** Identity of a run: a result belongs to the template version, sheet and choices it was made with. */
export function runToken(
  item: Pick<QueueItem, "template" | "choices" | "headerRow" | "sourceSheet">,
): string {
  return JSON.stringify([
    item.sourceSheet ?? null,
    item.template?.id ?? null,
    item.template?.version ?? null,
    item.choices.month ?? null,
    item.choices.company ?? null,
    item.choices.asOfDate ?? null,
    item.headerRow ?? null,
  ]);
}

export function newQueueItem(id: string, file: { name: string; size: number }): QueueItem {
  return {
    id,
    fileId: id,
    fileName: file.name,
    fileSize: file.size,
    status: "reading",
    suggestions: { period: [], company: null },
    choices: {},
    requires: NO_CHOICES,
  };
}
