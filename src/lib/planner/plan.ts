/**
 * Tree ↔ flat-json for the `plan` field of a `project_planner` record.
 * Shared by the planner screen (save/load/import) and any consumer that
 * wants to read a stored plan — e.g. the EPC dashboard's milestone panel,
 * which derives its macro-level schedule from the L1 plan instead of a
 * hand-kept register.
 */
import { PTask, setNextId } from './engine';

export interface PlanNode {
  id: number;
  p: number | null;
  name: string;
  dur: number;
  pct: number;
  pred: number[];
  open: boolean;
  rem?: string;
  as?: string;
  ae?: string;
  /** Start offset in days from project start (imported "Start Month"). */
  off?: number;
  /** Imported plan-end date ISO yyyy-mm-dd, when present. */
  pe?: string;
  /** The sheet's own task number (Excel import: 10, 10.1, 10.11). */
  no?: string;
  /** Plan status: 'draft' editable, 'approved' baseline frozen. */
  st?: string;
}

export function serialize(roots: PTask[]): string {
  const out: PlanNode[] = [];
  const walk = (list: PTask[]): void => {
    for (const t of list) {
      out.push({ id: t.id, p: t.parent?.id ?? null, name: t.name, dur: t.dur, pct: t.pct, pred: [...t.pred], open: t.open, rem: t.rem ?? '', as: t.as ?? '', ae: t.ae ?? '', off: t.off ?? 0, pe: t.pe ?? undefined, no: t.no || undefined });
      walk(t.kids);
    }
  };
  walk(roots);
  return JSON.stringify(out);
}

export function hydrate(json: string): PTask[] {
  const nodes: PlanNode[] = JSON.parse(json) as PlanNode[];
  const byId = new Map<number, PTask>();
  const roots: PTask[] = [];
  for (const n of nodes) {
    const t: PTask = { id: n.id, name: n.name, dur: Math.max(1, n.dur), pct: n.pct, pred: [...n.pred], open: n.open, rem: n.rem ?? '', as: n.as ?? '', ae: n.ae ?? '', off: n.off ? Math.round(n.off) : undefined, pe: n.pe, no: n.no || undefined, kids: [], parent: null };
    byId.set(n.id, t);
    if (n.p === null || !byId.has(n.p)) roots.push(t);
  }
  for (const n of nodes) {
    const t = byId.get(n.id)!;
    if (n.p !== null) {
      const parent = byId.get(n.p);
      if (parent) {
        t.parent = parent;
        parent.kids.push(t);
      }
    }
  }
  setNextId(nodes.length ? Math.max(...nodes.map((n) => n.id)) + 1 : 1);
  return roots;
}

/** The freshest `project_planner` row's plan json, or null. */
export function latestPlanJson(rows: { data: Record<string, unknown>; updatedAt?: string | null }[]): string | null {
  const sorted = [...rows].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  for (const r of sorted) {
    const plan = String(r.data.plan ?? '');
    if (plan) return plan;
  }
  return null;
}

/**
 * Given planner data and a selected parent value, return the children to show
 * in a cascading task dropdown. Tries (in order):
 *
 *  1. Direct children-map key match by exact name or suffix match.
 *  2. Parent-ID reverse lookup: resolve the parentVal to a node id, then
 *     return all nodes whose parent id equals that id. This handles the case
 *     where the selected value is a *task* name (not a phase name) — the
 *     children map is keyed by phase name, so a task-name parent always misses.
 */
export function plannerChildrenFor(
  planner: { children: Record<string, string[]>; idByName: Record<string, number>; idToNode: Record<number, { id: number; p: number | null; name: string }> },
  parentVal: string,
): string[] | undefined {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const trimmed = norm(parentVal);
  if (!trimmed) return undefined;
  // 1) direct children-map lookup with normalised name
  const direct = Object.keys(planner.children).find((k) => k === trimmed || trimmed.endsWith(norm(k)));
  if (direct) {
    const kids = planner.children[direct];
    if (kids.length > 0) {
      console.log('[plan.ts] childrenMap hit direct=' + direct + ' kids=' + kids.length);
      return kids;
    }
  }
  // 2) parent-ID reverse lookup — resolve parentVal to a node id, then
  //    return all nodes whose parent id equals that id.
  const pid = planner.idByName[trimmed];
  if (pid !== undefined) {
    const kids = Object.values(planner.idToNode)
      .filter((n) => Number(n.p) === Number(pid))
      .map((n) => norm(String(n.name ?? '')))
      .filter(Boolean);
    console.log('[plan.ts] pidLookup pid=' + pid + ' kids=' + kids.length);
    if (kids.length > 0) return kids;
  }
  // 3) fallback: scan all nodes for one whose name matches and has children
  const match = Object.values(planner.idToNode).find((n) => norm(String(n.name ?? '')) === trimmed);
  if (match) {
    const kids = Object.values(planner.idToNode)
      .filter((n) => Number(n.p) === Number(match.id))
      .map((n) => norm(String(n.name ?? '')))
      .filter(Boolean);
    console.log('[plan.ts] fallback match id=' + match.id + ' kids=' + kids.length);
    if (kids.length > 0) return kids;
  }
  return undefined;
}
