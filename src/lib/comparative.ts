/**
 * Comparative statement maths — shared between the /epc/comparative screen,
 * the rate-sheet import and the print/CSV exports, so every surface shows
 * the same numbers (the desk rule: nothing stored as a snapshot).
 *
 * Data shapes are the register fields, not the client's single-object desk
 * shape: suppliers and quote terms are table rows ({ s, … }) carried on the
 * RFQ, marks/decisions/criteria on the comparative_statements row.
 */

import { lineRate } from '@/lib/boq-price';
import type { RecordRow } from '@/lib/types';

export const CST_KEY = 'comparative_statements';
export const AWD_KEY = 'award_lines';

/**
 * An RFQ's quantity claims on its indents are live while the row is in
 * flight: `Closed` (settled) and `Cancelled` (the issuance ladder's cancel
 * word, and the legacy cancel word) release the quantity back to the indent
 * pool. Mirrors the backend cap's release set, so the coverage tab and the
 * save guard never disagree with `assertRfqIndentQty`.
 */
export function rfqActive(status: unknown): boolean {
  const s = String(status ?? '');
  return s !== 'Closed' && s !== 'Cancelled';
}

/* ------------------------------------------------------------------ */
/*  Row shapes                                                        */
/* ------------------------------------------------------------------ */

export interface CstCriterion {
  id: string;
  name: string;
}

export function criteriaOf(row: RecordRow | undefined): CstCriterion[] {
  const t = row?.data?.criteria;
  if (!Array.isArray(t)) return [];
  return t
    .filter((c): c is Record<string, unknown> => c !== null && typeof c === 'object' && !Array.isArray(c))
    .map((c) => ({
      id: String(c.id ?? ''),
      name: String(c.name ?? ''),
    }))
    .filter((c) => c.id !== '');
}

/* The technical marks are now per-criterion Yes / No / Ok answers. A "No" on
 * any criterion disqualifies the supplier for the technical stage; "Yes" and
 * "Ok" both count as accepted. */
export type MarkValue = 'Yes' | 'No' | 'Ok';

export function marksOf(row: RecordRow | undefined): Map<string, Map<string, MarkValue>> {
  const out = new Map<string, Map<string, MarkValue>>();
  const t = row?.data?.marks;
  if (Array.isArray(t)) {
    for (const m of t) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
      const s = String(m.s ?? '');
      const c = String(m.c ?? '');
      const v = String(m.v ?? '');
      if (!s || !c || !['Yes', 'No', 'Ok'].includes(v)) continue;
      let per = out.get(s);
      if (!per) {
        per = new Map();
        out.set(s, per);
      }
      per.set(c, v as MarkValue);
    }
  }
  return out;
}

export function decisionsOf(row: RecordRow | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const t = row?.data?.decision;
  if (Array.isArray(t)) {
    for (const d of t) {
      if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
      const s = String(d.supplier ?? '');
      const v = String(d.decision ?? '');
      if (s && v) out.set(s, v);
    }
  }
  return out;
}

export function remarksOf(row: RecordRow | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const t = row?.data?.decision;
  if (Array.isArray(t)) {
    for (const d of t) {
      if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
      const s = String(d.supplier ?? '');
      if (s) out.set(s, String(d.remark ?? ''));
    }
  }
  return out;
}

/** The seven default criteria of the client's desk, one per row of the table. */
export function defaultCriteria(): CstCriterion[] {
  return [
    { id: 'c0', name: 'Conformity to specification and approved make' },
    { id: 'c1', name: 'Test certificates and BIS / ISI marking' },
    { id: 'c2', name: 'Past supply experience in similar projects' },
    { id: 'c3', name: 'Delivery capacity and stock availability' },
    { id: 'c4', name: 'Sample approval and quality assurance' },
    { id: 'c5', name: 'Warranty and after-sales support' },
    { id: 'c6', name: 'Statutory documents (GST, PAN, registrations)' },
  ];
}

/* ------------------------------------------------------------------ */
/*  Suppliers and quote terms on the RFQ row                         */
/* ------------------------------------------------------------------ */

/** Supplier rows: { s | name, contact, phone } — s is the supplier name. */
export function suppliersOf(rfq: RecordRow | undefined, quotes: RecordRow[] = []): string[] {
  const t = rfq?.data?.suppliers;
  if (Array.isArray(t)) {
    const out: string[] = [];
    for (const s of t) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
      const name = String(s.s ?? s.name ?? '').trim();
      if (name && !out.includes(name)) out.push(name);
    }
    if (out.length > 0) return out;
  }
  const rfqRef = rfq?.ref ?? '';
  const names = new Set<string>();
  for (const q of quotes) {
    if (String(q.data.rfqRef ?? '') === rfqRef) {
      const v = String(q.data.vendor ?? '').trim();
      if (v) names.add(v);
    }
  }
  return [...names].sort();
}

/**
 * The invited-supplier row's contact fields. `email` and `gst` were added
 * after the register shipped: rows saved before them simply carry no key,
 * so the read back is '' rather than a crash.
 */
export function supplierContact(rfq: RecordRow | undefined, s: string): { contact: string; phone: string; email: string; gst: string } {
  const t = rfq?.data?.suppliers;
  if (Array.isArray(t)) {
    for (const r of t) {
      if (r && typeof r === 'object' && !Array.isArray(r) && String(r.s ?? '').trim() === s) {
        return { contact: String(r.contact ?? ''), phone: String(r.phone ?? ''), email: String(r.email ?? ''), gst: String(r.gst ?? '') };
      }
    }
  }
  return { contact: '', phone: '', email: '', gst: '' };
}

/** Quote terms { s, pay, days, valid, gst, freight } keyed by supplier. */
export function termsOf(rfq: RecordRow | undefined): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const t = rfq?.data?.supTerms;
  if (Array.isArray(t)) {
    for (const r of t) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const s = String(r.s ?? '').trim();
      if (!s) continue;
      out.set(s, {
        pay: String(r.pay ?? ''),
        days: String(r.days ?? ''),
        valid: String(r.valid ?? ''),
        gst: String(r.gst ?? ''),
        freight: String(r.freight ?? ''),
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Quotes (rfq_quotes) as a comparison grid                          */
/* ------------------------------------------------------------------ */

export interface RfqView {
  rfq: RecordRow;
  /** RFQ item lines: { boqRef, qty }, in sheet order. */
  lines: { boqRef: string; qty: number }[];
  /** Suppliers invited on the RFQ; an untracked vendor that has quotes is appended. */
  sups: string[];
  /** rate[supplier][boqRef] — the comparison grid. */
  rate: Map<string, Map<string, number>>;
  terms: Map<string, Record<string, string>>;
  /** The comparative_statements row (marks, decisions, clearance). */
  cst: RecordRow | undefined;
}

export function linesOfRfq(rfq: RecordRow | undefined): { boqRef: string; qty: number }[] {
  if (!rfq) return [];
  const out: { boqRef: string; qty: number }[] = [];
  const seen = new Map<string, number>();
  const push = (boqRef: unknown, qty: unknown) => {
    const ref = String(boqRef ?? '').trim();
    const q = Number(qty) || 0;
    if (ref === '' || q <= 0) return;
    seen.set(ref, (seen.get(ref) ?? 0) + q);
  };
  const t = rfq.data.lines;
  if (Array.isArray(t)) {
    for (const l of t) {
      if (l && typeof l === 'object' && !Array.isArray(l)) push((l as Record<string, unknown>).boqRef, (l as Record<string, unknown>).qty);
    }
  } else {
    // Old rows: the head reference with its single quantity.
    push(rfq.data.boqRef, rfq.data.quantity);
  }
  // The redesigned per-item table adds its own BOQ and indent-sourced lines;
  // the same item asked from two sources totals up, like the indent cap does.
  const items = rfq.data.rfqItems;
  if (Array.isArray(items)) {
    for (const it of items) {
      if (it && typeof it === 'object' && !Array.isArray(it)) {
        const row = it as Record<string, unknown>;
        if (String(row.source ?? '').trim() === 'manual') continue; // no register ref behind it
        push(row.itemCode, row.qty);
      }
    }
  }
  for (const [boqRef, qty] of seen) out.push({ boqRef, qty });
  return out;
}

/**
 * Build the comparison view for one RFQ. Quotes carry boqRef + vendor; the
 * grid fills rate[supplier][boqRef] from every quote row of this RFQ. A
 * vendor that answered with a quote but was never invited on the RFQ is
 * appended, so a late-arriving sheet still shows.
 */
export function viewOf(rfq: RecordRow, quotes: RecordRow[], cst: RecordRow | undefined): RfqView {
  const lines = linesOfRfq(rfq);
  const ref = rfq.ref;
  const rate = new Map<string, Map<string, number>>();
  const sups = new Set(suppliersOf(rfq, quotes));
  for (const q of quotes) {
    if (String(q.data.rfqRef ?? '') !== ref) continue;
    const s = String(q.data.vendor ?? '').trim();
    const b = String(q.data.boqRef ?? '').trim();
    const v = Number(q.data.unitRate ?? 0);
    if (!s || !b || !(v > 0)) continue;
    sups.add(s);
    let per = rate.get(s);
    if (!per) {
      per = new Map();
      rate.set(s, per);
    }
    per.set(b, v);
  }
  return {
    rfq,
    lines,
    sups: Array.from(sups),
    rate,
    terms: termsOf(rfq),
    cst,
  };
}

export function qrate(v: RfqView, supplier: string, boqRef: string): number {
  return Number(v.rate.get(supplier)?.get(boqRef) ?? 0);
}

/** Lowest qualifying rate for one item; disqualified suppliers never win. */
export function lowestOf(v: RfqView, boqRef: string, onlyQualified = true): { rate: number; supplier: string } | null {
  let best: { rate: number; supplier: string } | null = null;
  for (const s of v.sups) {
    if (onlyQualified && !eligible(v, s)) continue;
    const r = qrate(v, s, boqRef);
    if (r > 0 && (!best || r < best.rate)) best = { rate: r, supplier: s };
  }
  return best;
}

/* ------------------------------------------------------------------ */
/*  Technical stage                                                   */
/* ------------------------------------------------------------------ */

export function eligible(v: RfqView, supplier: string): boolean {
  const cst = v.cst;
  if (!cst) return true;
  // A skipped technical stage compares every invited supplier.
  if (String(cst.data.skipTech ?? '') === 'true' || String(cst.data.skipTech ?? '') === '1') return true;
  const t = String(cst.data.cleared ?? '');
  if (t !== 'true' && t !== '1') return true;
  const d = decisionsOf(cst).get(supplier);
  return d === 'Qualified' || d === undefined;
}

/** The RFQ list's Technical column: Skipped / Cleared / In evaluation / Not started. */
export function techState(v: RfqView): string {
  if (String(v.cst?.data.skipTech ?? '') === 'true' || String(v.cst?.data.skipTech ?? '') === '1') return 'Skipped';
  if (String(v.cst?.data.cleared ?? '') === 'true' || String(v.cst?.data.cleared ?? '') === '1') return 'Cleared';
  return marksOf(v.cst ?? undefined).size > 0 ? 'In evaluation' : 'Not started';
}

export interface TechResult {
  /** Every criterion carries a Yes/No/Ok answer. */
  all: boolean;
  /** Criteria answered "No" — they lower the supplier's technical score. */
  fails: string[];
  /** Criteria answered "Ok" — scored half (1 vs Yes's 2, No's 0); they rank
   *  the supplier between a clean Yes and a No. */
  oks: string[];
  auto: 'Incomplete' | 'Qualified' | 'On hold' | 'Disqualified';
}

/** Technical score of one supplier's answered grid: Yes=2, Ok=1, No=0.
 *  `null` when any criterion is still unanswered (that supplier is
 *  Incomplete and does not take part in the ranking). */
export function techScore(v: RfqView, supplier: string): number | null {
  const crits = criteriaOf(v.cst);
  const marks = marksOf(v.cst).get(supplier);
  if (!marks || crits.length === 0) return null;
  let score = 0;
  for (const c of crits) {
    const val = marks.get(c.id);
    if (val === undefined) return null;
    score += val === 'Yes' ? 2 : val === 'Ok' ? 1 : 0;
  }
  return score;
}

/** The recommendation is RELATIVE, not per-supplier: invited suppliers are
 *  ranked against each other. The lowest technical score — the most "No"
 *  answers — is Disqualified; every supplier strictly above the bottom is
 *  Qualified. Ties at the bottom share Disqualified; a single completed
 *  supplier (nothing to lose to) is Qualified once all its criteria are
 *  answered. A grid with any "—" is still Incomplete. */
export function techResult(v: RfqView, supplier: string): TechResult {
  const crits = criteriaOf(v.cst);
  const marks = marksOf(v.cst).get(supplier);
  let answered = 0;
  const fails: string[] = [];
  const oks: string[] = [];
  for (const c of crits) {
    const val = marks?.get(c.id);
    if (val === undefined) continue;
    answered += 1;
    if (val === 'No') fails.push(c.name);
    else if (val === 'Ok') oks.push(c.name);
  }
  const all = crits.length > 0 && answered === crits.length;
  if (!all) return { all, fails, oks, auto: 'Incomplete' };
  const scores = v.sups.map((s) => techScore(v, s)).filter((x): x is number => x !== null);
  if (scores.length <= 1) return { all, fails, oks, auto: 'Qualified' };
  const worst = Math.min(...scores);
  const mine = techScore(v, supplier) ?? scores[0];
  return { all, fails, oks, auto: mine === worst ? 'Disqualified' : 'Qualified' };
}

export interface ClearCheck {
  label: string;
  ok: boolean;
  detail: string;
}

/** The six clearance gates of the client's desk, in order. */
export function clearChecks(v: RfqView): ClearCheck[] {
  const cst = v.cst;
  const decs = decisionsOf(cst);
  const remarks = remarksOf(cst);
  const miss: string[] = [];
  const undecided: string[] = [];
  const deviated: string[] = [];
  let qualified = 0;
  for (const s of v.sups) {
    const res = techResult(v, s);
    if (!res.all) miss.push(s);
    const d = decs.get(s);
    if (!d) undecided.push(s);
    else {
      if (d === 'Qualified') qualified += 1;
      const rec = res.auto === 'Qualified' ? 'Qualified' : res.auto === 'On hold' ? 'Hold' : res.auto === 'Disqualified' ? 'Disqualified' : '';
      if (rec && d !== rec && !(remarks.get(s) || '').trim()) deviated.push(s);
    }
  }
  const L = (a: string[]) => a.join(', ');
  return [
    { label: 'At least one supplier invited', ok: v.sups.length > 0, detail: '' },
    { label: 'Yes/No/Ok answered for every criterion', ok: v.sups.length > 0 && miss.length === 0, detail: L(miss) },
    { label: 'Decision recorded for every supplier', ok: v.sups.length > 0 && undecided.length === 0, detail: L(undecided) },
    { label: 'Remark given where the decision differs from the recommendation', ok: deviated.length === 0, detail: L(deviated) },
    { label: 'At least one supplier qualified', ok: qualified > 0, detail: '' },
    { label: 'Clearing authority named', ok: !!String(cst?.data.clearedBy ?? '').trim(), detail: '' },
  ];
}

export function isCleared(cst: RecordRow | undefined): boolean {
  const t = String(cst?.data.cleared ?? '');
  return t === 'true' || t === '1';
}

/** The RFQ's technical stage was skipped: commercial compares all suppliers. */
export function isSkipped(cst: RecordRow | undefined): boolean {
  const t = String(cst?.data.skipTech ?? '');
  return t === 'true' || t === '1';
}

/* ------------------------------------------------------------------ */
/*  Commercial stage                                                  */
/* ------------------------------------------------------------------ */

export function qualified(v: RfqView): string[] {
  // A skipped technical stage compares every invited supplier on price.
  if (String(v.cst?.data.skipTech ?? '') === 'true' || String(v.cst?.data.skipTech ?? '') === '1') return [...v.sups];
  if (!isCleared(v.cst)) return [];
  const decs = decisionsOf(v.cst);
  return v.sups.filter((s) => decs.get(s) === 'Qualified');
}

export interface SupplierStats {
  /** Sum of qty × rate over every item the supplier quoted. */
  basic: number;
  /** Items quoted, and the number of RFQ lines. */
  quoted: number;
  total: number;
  complete: boolean;
  gst: number;
  gstAmt: number;
  freight: number;
  landed: number;
  /** 0 = partial quote (not ranked); 1 = L1, 2 = L2, … */
  rank: number;
  /** Basic total versus the BOQ rate for the same items, as a percentage. */
  vsBoqPct: number;
  boqBase: number;
}

export function commStats(v: RfqView, boqByRef: Map<string, RecordRow>): Map<string, SupplierStats> {
  const out = new Map<string, SupplierStats>();
  const q = qualified(v);
  const terms = v.terms;
  for (const s of q) {
    let basic = 0;
    let n = 0;
    let boqBase = 0;
    for (const l of v.lines) {
      const r = qrate(v, s, l.boqRef);
      if (r > 0) {
        basic += l.qty * r;
        n += 1;
        const b = boqByRef.get(l.boqRef);
        if (b) boqBase += l.qty * lineRate(b);
      }
    }
    const t = terms.get(s) ?? {};
    const gst = Number(t.gst) || 0;
    const freight = Number(t.freight) || 0;
    const gstAmt = (basic * gst) / 100;
    out.set(s, {
      basic,
      quoted: n,
      total: v.lines.length,
      complete: v.lines.length > 0 && n === v.lines.length,
      gst,
      gstAmt,
      freight,
      landed: basic + gstAmt + freight,
      rank: 0,
      vsBoqPct: boqBase > 0 ? ((basic - boqBase) / boqBase) * 100 : 0,
      boqBase,
    });
  }
  // L1/L2 ranking: only complete quotes are ranked, by landed total.
  [...out.values()]
    .filter((x) => x.complete)
    .sort((a, b) => a.landed - b.landed)
    .forEach((x, i) => {
      x.rank = i + 1;
    });
  return out;
}

/** Return the L1 supplier name (rank 1) from the stats map, or undefined. */
export function l1Of(stats: Map<string, SupplierStats>): string | undefined {
  for (const [name, s] of stats.entries()) {
    if (s.rank === 1) return name;
  }
  return undefined;
}

/** Sum of awarded items (qty × rate of the awarded supplier). */
export function awardedTotal(v: RfqView, awards: Map<string, string>): number {
  let t = 0;
  for (const l of v.lines) {
    const s = awards.get(l.boqRef);
    if (s) t += l.qty * qrate(v, s, l.boqRef);
  }
  return t;
}

/* ------------------------------------------------------------------ */
/*  Awards (award_lines)                                              */
/* ------------------------------------------------------------------ */

export function awardsOf(rows: RecordRow[], rfqRef: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    if (String(r.data.rfqRef ?? '') !== rfqRef) continue;
    const b = String(r.data.boqRef ?? '').trim();
    const s = String(r.data.vendor ?? '').trim();
    if (b && s) out.set(b, s);
  }
  return out;
}

/** "One past the largest existing suffix" — the desk's numbering rule. */
export function nextCstNo(existing: RecordRow[]): string {
  let mx = 0;
  for (const r of existing) {
    const m = /(\d+)$/.exec(String(r.ref ?? ''));
    if (m) mx = Math.max(mx, Number(m[1]));
  }
  return `CST-${new Date().getFullYear()}-${String(mx + 1).padStart(3, '0')}`;
}
