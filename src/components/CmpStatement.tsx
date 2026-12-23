'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { fmtDay, inr, qtyf, useMoney } from '@/components/IndentDialog';
import { Button, Chip, Notice, Panel, type ChipTone } from '@/components/ui';
import { toast } from '@/components/toast';
import {
  AWD_KEY,
  CST_KEY,
  awardedTotal,
  awardsOf,
  clearChecks,
  commStats,
  criteriaOf,
  defaultCriteria,
  decisionsOf,
  isCleared,
  lowestOf,
  marksOf,
  qrate,
  remarksOf,
  techResult,
  techState,
  viewOf,
  type ClearCheck,
  eligible,
  suppliersOf,
  type CstCriterion,
  type RfqView,
  type SupplierStats,
} from '@/lib/comparative';
import { lineRate } from '@/lib/boq-price';
import { rupeesInWords } from '@/lib/amount-words';
import { buildL1PoDraft, poDraftData } from '@/lib/po-draft';
import { openPrintReport } from '@/lib/print-report';
import { projects, records } from '@/lib/services';
import { useSession } from '@/app/session';
import type { RecordRow } from '@/lib/types';

/**
 * The BOQ Indent Desk's "Comparative statement" tab, ported from the
 * /epc/comparative module onto the desk's live registers. It owns its own
 * csts + awards load and persistence, so the desk page only hands it the
 * RFQs, quotes, BOQ and the indent balance and lets it run the two-stage
 * technical → commercial comparison independently.
 *
 *   1. Technical evaluation: marks against weighted criteria, a recorded
 *      decision per supplier, then a named clearance. Everything locks.
 *   2. Commercial comparison: only the qualified suppliers, ranked on the
 *      landed total (basic + GST + freight), with L1/L2 and per-item awards.
 */

const PO_KEY = 'purchase_orders';

const TECH_TONE: Record<string, ChipTone> = {
  Cleared: 'ok',
  'In evaluation': 'warn',
  'Not started': 'mute',
};

const INP = 'mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none';
const INP_STYLE: CSSProperties = { border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' };
const CELL_BORDER: CSSProperties = { border: '1px solid var(--line)' };
const TH: CSSProperties = { border: '1px solid var(--line)', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.04em', fontSize: 11, fontWeight: 600 };
const TH_STYLE: CSSProperties = { ...TH, background: 'var(--panel-2)' };
const TERM_INPUT: CSSProperties = { ...INP_STYLE, width: 92, marginTop: 0, padding: '3px 6px' };

/** Today as YYYY-MM-DD from LOCAL date pieces. */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/*  Row-shape merge helpers (the same pure helpers the module keeps)   */
/* ------------------------------------------------------------------ */

type CstTable = Array<Record<string, unknown>>;

function asRows(v: unknown): CstTable {
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object' && !Array.isArray(r));
}

function mergeMark(rows: unknown, s: string, c: string, v: number | null): unknown {
  const list = asRows(rows);
  const i = list.findIndex((r) => String(r.s ?? '') === s && String(r.c ?? '') === c);
  if (v === null) {
    if (i >= 0) list.splice(i, 1);
  } else if (i >= 0) {
    list[i] = { s, c, v };
  } else {
    list.push({ s, c, v });
  }
  return list;
}

function mergeDecide(rows: unknown, s: string, decision: string, remark: string): unknown {
  const list = asRows(rows);
  const i = list.findIndex((r) => String(r.supplier ?? '') === s);
  const entry = { supplier: s, decision, remark };
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  return list;
}

function mergeTerm(rows: unknown, s: string, key: string, value: string): unknown {
  const list = asRows(rows);
  const i = list.findIndex((r) => String(r.s ?? '') === s);
  if (i >= 0) list[i] = { ...list[i], [key]: value };
  else list.push({ s, [key]: value });
  return list;
}

/** The L1 supplier of a stats map, or null when nobody quoted every item. */
function l1Of(stats: Map<string, SupplierStats>): string | null {
  const hit = [...stats.entries()].find(([, x]) => x.rank === 1);
  return hit ? hit[0] : null;
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function CmpTab({
  rfqs,
  quotes,
  boq,
  indented,
  onOpenRfq,
}: {
  rfqs: RecordRow[];
  quotes: RecordRow[];
  boq: RecordRow[];
  indented: Map<string, number>;
  onOpenRfq?: () => void;
}) {
  const { can } = useSession();
  const mayCreate = can('procurement:create');
  const mayBoq = can('boq:update');
  const money = useMoney();

  const [csts, setCsts] = useState<RecordRow[]>([]);
  const [awards, setAwards] = useState<RecordRow[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [selId, setSelId] = useState('');
  const [cstView, setCstView] = useState<'tech' | 'comm'>('tech');
  const [busy, setBusy] = useState(false);
  /** True once the one-shot load (csts/awards/pos/vendors) has finished. */
  const [loaded, setLoaded] = useState(false);
  /* 3.1/4: "Create PO to L1" — the PO-number series counts from the
     existing purchase orders, and the vendor master supplies the GSTIN
     and registered address. */
  const [pos, setPos] = useState<RecordRow[]>([]);
  const [vendors, setVendors] = useState<RecordRow[]>([]);
  const [l1Busy, setL1Busy] = useState(false);
  /* 5.2: the saved default terms — the one-shot draft starts from them,
     else the nine standard terms. */
  const [defaultTerms, setDefaultTerms] = useState('');

  const boqByRef = useMemo(() => new Map(boq.map((b) => [b.ref, b])), [boq]);

  const load = useCallback((): Promise<unknown[]> => {
    setLoadErr(null);
    return Promise.all([
      records.list(CST_KEY, { limit: 500 }).then((p) => setCsts(p.items)).catch((e) => setLoadErr(`Statements — ${e instanceof Error ? e.message : 'could not load'}`)),
      records.list(AWD_KEY, { limit: 500 }).then((p) => setAwards(p.items)).catch(() => setAwards([])),
      records.list(PO_KEY, { limit: 500 }).then((p) => setPos(p.items)).catch(() => setPos([])),
      records.list('vendor_master', { limit: 500 }).then((p) => setVendors(p.items)).catch(() => setVendors([])),
      records.list('company_profile', { limit: 1 }).then((p) => setDefaultTerms(String(p.items[0]?.data.defaultTerms ?? '').trim())).catch(() => setDefaultTerms('')),
    ]);
  }, []);

  useEffect(() => {
    void load().then(() => setLoaded(true));
  }, [load]);

  /* One-shot auto-open: never show the tab as a bare dropdown. Once the
     registers and RFQ lists are in, pick the RFQ with a saved statement
     first, else one with invited suppliers or quotes, else the first — and
     open the commercial view when it is already cleared. The ref guard
     keeps later reloads (post-save) from overwriting a manual choice. */
  const autoPicked = useRef(false);
  useEffect(() => {
    if (autoPicked.current || !loaded || rfqs.length === 0) return;
    autoPicked.current = true;
    const cstsFor = (r: RecordRow) => csts.find((c) => String(c.data.rfqRef ?? '') === r.ref);
    const pick =
      rfqs.find((r) => cstsFor(r)) ??
      rfqs.find((r) => suppliersOf(r, quotes).length > 0 || quotes.some((q) => String(q.data.rfqRef ?? '') === r.ref)) ??
      rfqs[0];
    if (!pick) return;
    setSelId(pick.id);
    setCstView(isCleared(cstsFor(pick)) ? 'comm' : 'tech');
  }, [loaded, rfqs, csts, quotes]);

  const rfq = useMemo(() => rfqs.find((r) => r.id === selId) ?? null, [rfqs, selId]);
  const cstRow = useMemo(
    () => (rfq ? csts.find((c) => String(c.data.rfqRef ?? '') === rfq.ref) : undefined),
    [csts, rfq],
  );
  const view = useMemo(() => (rfq ? viewOf(rfq, quotes, cstRow) : null), [rfq, quotes, cstRow]);
  const viewAwards = useMemo(
    () => (rfq ? awardsOf(awards, rfq.ref) : new Map<string, string>()),
    [awards, rfq],
  );
  const stats = useMemo(
    () => (view ? commStats(view, boqByRef) : new Map<string, SupplierStats>()),
    [view, boqByRef],
  );
  const cleared = view ? isCleared(view.cst) : false;

  function selectRfq(id: string, forceComm?: boolean) {
    setSelId(id);
    const r = rfqs.find((x) => x.id === id);
    const c = r ? csts.find((x) => String(x.data.rfqRef ?? '') === r.ref) : undefined;
    setCstView(forceComm === true || isCleared(c) ? 'comm' : 'tech');
  }

  /* ------------------------------------------------------------------ */
  /*  Statement persistence                                              */
  /* ------------------------------------------------------------------ */

  async function saveCst(mut: (d: Record<string, unknown>) => void): Promise<boolean> {
    if (!rfq || !view) return false;
    const base: Record<string, unknown> = cstRow
      ? { ...cstRow.data }
      : {
          rfqRef: rfq.ref,
          rfqNo: String(rfq.data.item ?? rfq.ref),
          subject: String(rfq.data.subject ?? rfq.data.remarks ?? ''),
          cutoff: 60,
          criteria: defaultCriteria().map((c) => ({ ...c })),
          status: 'In progress',
        };
    const draft = structuredClone(base);
    mut(draft);
    try {
      if (cstRow) await records.update(CST_KEY, cstRow.id, { data: draft });
      else await records.create(CST_KEY, { data: draft });
      // Reload so other tabs see the change, but debounce so rapid keystrokes
      // don't fight the user's input.
      debounceLoad();
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the statement', 'warn', 8000);
      return false;
    }
  }

  const _loadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debounceLoad = useCallback(() => {
    if (_loadTimer.current != null) clearTimeout(_loadTimer.current);
    _loadTimer.current = setTimeout(() => { _loadTimer.current = null; load(); }, 300);
  }, [load]);

  function onCstField(key: string, value: string | boolean): void {
    void saveCst((d) => {
      const prefix = ['criterionName:', 'criterionMax:', 'criterionMin:', 'criterionMust:'].find((pfx) => key.startsWith(pfx));
      if (prefix) {
        const cid = key.slice(prefix.length);
        const list = asRows(d.criteria);
        const i = list.findIndex((c) => String(c.id ?? '') === cid);
        if (i < 0) return;
        if (prefix === 'criterionName:') list[i] = { ...list[i], name: String(value) };
        else if (prefix === 'criterionMax:') list[i] = { ...list[i], max: Number(value) || 0 };
        else if (prefix === 'criterionMin:') list[i] = { ...list[i], min: Number(value) || 0 };
        else list[i] = { ...list[i], must: value === true };
        d.criteria = list;
        return;
      }
      if (key === 'cutoff') d.cutoff = Number(value) || 0;
      else d[key] = value; // clearedBy, clearanceRemark, …
    });
  }

  async function addCriterion(): Promise<void> {
    if (!view) return;
    await saveCst((d) => {
      const list = asRows(d.criteria);
      list.push({ id: `x${Date.now()}`, name: 'New criterion', max: 10, min: 0, must: false });
      d.criteria = list;
    });
  }

  async function removeCriterion(id: string): Promise<void> {
    if (!view) return;
    await saveCst((d) => {
      d.criteria = asRows(d.criteria).filter((c) => String(c.id ?? '') !== id);
      d.marks = asRows(d.marks).filter((m) => String(m.c ?? '') !== id);
    });
  }

  async function applyRecommended(): Promise<void> {
    console.log('[applyRecommended] called, view:', !!view, 'cleared:', cleared);
    if (!view || cleared) return;
    console.log('[applyRecommended] suppliers:', view.sups);
    for (const s of view.sups) {
      const res = techResult(view, s);
      console.log('[applyRecommended]', s, '=>', res.auto, 'all:', res.all, 'fails:', res.fails);
    }
    await saveCst((d) => {
      const list = asRows(d.decision);
      for (const s of view.sups) {
        const res = techResult(view, s);
        const rec = res.auto === 'Qualified' ? 'Qualified' : res.auto === 'Not qualified' ? 'Disqualified' : '';
        if (!rec) continue;
        const i = list.findIndex((r) => String(r.supplier ?? '') === s);
        const cur = i >= 0 ? list[i] : undefined;
        const remark =
          res.fails.length > 0 && rec === 'Disqualified'
            ? String(cur?.remark ?? '') || `Failed mandatory: ${res.fails.join(', ')}`
            : String(cur?.remark ?? '');
        const entry = { supplier: s, decision: rec, remark };
        if (i >= 0) list[i] = entry;
        else list.push(entry);
      }
      d.decision = list;
    });
  }

  async function clearTech(): Promise<void> {
    if (!view) return;
    const bad = clearChecks(view).filter((c) => !c.ok);
    if (bad.length > 0) {
      toast(`Cannot clear yet: ${bad[0].label}${bad[0].detail ? ` (${bad[0].detail})` : ''}`, 'warn', 10000);
      return;
    }
    const okSave = await saveCst((d) => {
      d.cleared = true;
      d.clearedOn = todayIso();
      d.status = 'Cleared';
    });
    if (okSave && rfq) {
      await records.update('rfq_registers', rfq.id, { data: { status: 'Commercial evaluation' } }).catch(() => undefined);
      setCstView('comm');
      toast('Technical evaluation cleared. Commercial comparison is open.', 'ok');
    }
  }

  async function reopenTech(): Promise<void> {
    if (!view || !rfq) return;
    if (!window.confirm('Reopen the technical evaluation? Recorded awards for this RFQ will be removed.')) return;
    await saveCst((d) => {
      d.cleared = false;
      d.clearanceRemark = '';
      d.status = 'In progress';
    });
    for (const a of awards) {
      if (String(a.data.rfqRef ?? '') === rfq.ref) {
        await records.remove(AWD_KEY, a.id).catch(() => undefined);
      }
    }
    await records.update('rfq_registers', rfq.id, { data: { status: 'Offers received' } }).catch(() => undefined);
    setCstView('tech');
    toast('Technical evaluation reopened. Awards were removed.', 'ok');
    load();
  }

  /* ------------------------------------------------------------------ */
  /*  Commercial stage actions                                          */
  /* ------------------------------------------------------------------ */

  async function applyAward(boqRef: string, supplier: string): Promise<void> {
    if (!view || !rfq) return;
    const line = view.lines.find((l) => l.boqRef === boqRef);
    if (!line) return;
    const rate = supplier ? qrate(view, supplier, boqRef) : 0;
    const existing = awards.find(
      (a) => String(a.data.rfqRef ?? '') === rfq.ref && String(a.data.boqRef ?? '') === boqRef,
    );
    const payload: Record<string, unknown> = {
      rfqRef: rfq.ref,
      rfqNo: String(rfq.data.item ?? rfq.ref),
      boqRef,
      item: String(boqByRef.get(boqRef)?.data.description ?? boqRef),
      qty: line.qty,
      vendor: supplier,
      // 6.2: the award is live while the order stands; issue/cancel of the
      // PO flips this between Awarded and Cancelled.
      status: 'Awarded',
    };
    if (supplier && rate > 0) {
      payload.awardedRate = rate;
      payload.amount = Math.round(rate * line.qty * 100) / 100;
    }
    try {
      if (!supplier) {
        if (existing) await records.remove(AWD_KEY, existing.id);
      } else if (existing) {
        await records.update(AWD_KEY, existing.id, { data: payload });
      } else {
        await records.create(AWD_KEY, { data: payload });
      }
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the award', 'warn');
    }
  }

  async function awardAll(mode: 'lowest' | 'l1'): Promise<void> {
    if (!view || !rfq) return;
    if (!cleared) {
      toast('Technical clearance is pending. Clear it in the technical view first.', 'warn');
      return;
    }
    const chosen = new Map<string, string>();
    if (mode === 'l1') {
      const l1 = l1Of(stats);
      if (!l1) {
        toast('No supplier quoted every item, so there is no L1 to award everything to.', 'warn', 8000);
        return;
      }
      for (const l of view.lines) {
        if (qrate(view, l1, l.boqRef) > 0) chosen.set(l.boqRef, l1);
      }
    } else {
      for (const l of view.lines) {
        const lo = lowestOf(view, l.boqRef, true);
        if (lo) chosen.set(l.boqRef, lo.supplier);
      }
    }
    if (chosen.size === 0) {
      toast('No qualified supplier has rates to award.', 'warn');
      return;
    }
    await Promise.all([...chosen.entries()].map(([b, s]) => applyAward(b, s)));
    toast(`Awarded ${chosen.size} item(s).`, 'ok');
  }

  async function updateBoqRates(): Promise<void> {
    if (!view || !rfq) return;
    if (!mayBoq) {
      toast('You do not have BOQ update rights.', 'warn');
      return;
    }
    let n = 0;
    for (const l of view.lines) {
      const s = viewAwards.get(l.boqRef);
      if (!s) continue;
      const rate = qrate(view, s, l.boqRef);
      if (!(rate > 0)) continue;
      const bRow = boqByRef.get(l.boqRef);
      if (!bRow) continue;
      try {
        await records.update('boq_register', bRow.id, { data: { rate: String(Math.round(rate)) } });
        n++;
      } catch {
        // One failed line is reported in the total; the rest stand.
      }
    }
    toast(n > 0 ? `Updated ${n} BOQ rate(s) from the awarded quotes.` : 'Award some items first.', n > 0 ? 'ok' : 'warn', 8000);
  }

  async function createPos(): Promise<void> {
    if (!view || !rfq) return;
    if (!mayCreate) {
      toast('You do not have PO create rights.', 'warn');
      return;
    }

    // 2.2: only one live PO per RFQ. A cancelled PO does not count.
    const anyLive = awards.some(
      (a) => String(a.data.rfqRef ?? '') === rfq.ref && String(a.data.poRef ?? '').trim() !== '' && String(a.data.status ?? '') !== 'Cancelled',
    );
    if (anyLive) {
      toast('A purchase order button stays disabled and the reason is shown next to the RFQ.', 'warn', 8000);
      return;
    }

    if (!cleared) {
      toast('Technical evaluation is not cleared. The PO can be raised only on the L1 vendor of an RFQ cleared by the EIC.', 'warn', 8000);
      return;
    }

    // L1 vendor = supplier ranked 1 in commercial stats.
    const l1 = l1Of(stats);
    if (!l1) {
      toast('No L1 vendor found. Clear the technical evaluation and ensure at least one supplier has a landed total.', 'warn', 8000);
      return;
    }
    // 2.1(b): L1 must be marked Qualified in the technical comparison.
    if (!eligible(view, l1)) {
      toast(`PO cannot be raised — ${l1} is not marked Qualified in the technical evaluation.`, 'warn', 10000);
      return;
    }

    // Build one PO per awarded item, all pointing at the L1 vendor.
    const missing = awards.filter(
      (a) => String(a.data.rfqRef ?? '') === rfq.ref && !String(a.data.poRef ?? '').trim(),
    );
    if (missing.length === 0) {
      toast('Every awarded item already has a PO reference.', 'warn');
      return;
    }

    const site = String(rfq.data.deliverySite ?? '').trim();
    const prRef = String(rfq.data.prRef ?? '').trim();
    const rfqNo = String(rfq.data.item ?? rfq.ref);
    const poDate = todayIso();
    const deliveryDate = String(rfq.data.dueDate ?? '').trim();
    const terms = String(rfq.data.rfqTerms ?? '').trim();

    let n = 0;
    for (const a of missing) {
      const rate = Number(a.data.awardedRate ?? 0);
      const qty = Number(a.data.qty ?? 0);
      const boqRef = String(a.data.boqRef ?? '');
      const itemDesc = String(a.data.item ?? '').trim() || boqRef;
      const gstPct = qrateForSupplier(view, l1, boqRef, 'gst');
      const freight = qrateForSupplier(view, l1, boqRef, 'freight');
      const valueInL = qty > 0 && rate > 0 ? Math.round((rate * qty) / 100000 * 100) / 100 : 0;
      const paymentTerms = qrateForSupplier(view, l1, boqRef, 'pay');
      // Delivery date comes from the RFQ due date; individual quote
      // delivery-days terms are noted in the quote but the PO date is the
      // table's single dated promise.

      try {
        const created = await records.create(PO_KEY, {
          data: {
            vendor: l1,
            item: itemDesc,
            qty,
            serviceLine: 'EPC',
            discipline: 'Process',
            value: valueInL,
            paymentTerms,
            gstPct: gstPct || 0,
            freight: freight || 0,
            deliveryDate: deliveryDate || undefined,
            promised: deliveryDate || undefined,
            status: 'Draft',
            prRef: prRef || undefined,
            rfqRef: rfq.ref,
            poNumber: `PO-${poDate.slice(0, 4)}-${String(n + 1).padStart(3, '0')}`,
            poDate,
            deliverySite: site || undefined,
            terms: terms || undefined,
          },
        });
        await records.update(AWD_KEY, a.id, { data: { poRef: created.ref } });
        // Non-L1 vendors → Rejected; L1 → Accepted.
        for (const qRow of quotes) {
          if (String(qRow.data.rfqRef ?? '') !== rfq.ref) continue;
          const qv = String(qRow.data.vendor ?? '').trim();
          if (!qv) continue;
          await records.update('rfq_quotes', qRow.id, {
            data: { status: qv === l1 ? 'Accepted' : 'Rejected' },
          });
        }
        await records.update('rfq_registers', rfq.id, { data: { status: 'PO placed' } });
        n++;
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not create the PO', 'warn', 10000);
        return;
      }
    }
    load();
    toast(`Created ${n} PO(s) from RFQ ${rfqNo} for L1 vendor ${l1}.`, 'ok', 10000);
  }

  /* 3.1/3.2/4 — "Create PO to L1": the single prefilled PO draft pulled
     from the RFQ and its L1 quotation, written straight to a Draft row.
     4.2 leaves out qty-0 items; 4.3 keeps the on-screen totals on the row
     (value in ₹L, gstPct and freight carried); 4.4/4.1 leave the issuedBy
     and pre-issue fields to the Purchase order tab's flow. */
  async function createPoL1(): Promise<void> {
    if (!view || !rfq) return;
    if (!mayCreate) {
      toast('You do not have PO create rights.', 'warn');
      return;
    }
    if (!cleared) {
      toast('The order can be pulled only after the technical evaluation is cleared.', 'warn', 8000);
      return;
    }
    setL1Busy(true);
    try {
      // The delivery-site fallback: the project stage names.
      let projectSites: string[] = [];
      try {
        const stages = await projects.list({ kind: 'stage' });
        const names = new Set<string>();
        for (const p of stages) if (String(p.name ?? '').trim()) names.add(String(p.name).trim());
        projectSites = [...names];
      } catch {
        projectSites = [];
      }
      const draft = buildL1PoDraft({ rfq, view, stats, boqByRef, projectSites, pos, vendors, defaultTerms });
      if (!draft) {
        toast('No L1 supplier — no vendor has quoted every item on this RFQ.', 'warn', 8000);
        return;
      }
      await records.create(PO_KEY, {
        data: {
          ...poDraftData(draft),
          item: draft.lines.map((l) => `${l.boqRef} ${l.desc}`.trim()).join('; ') || draft.poNo,
          qty: String(draft.lines.reduce((s, l) => s + (Number(l.qty) || 0), 0)),
          status: 'Draft',
          serviceLine: 'EPC',
          discipline: 'Process',
          prRef: draft.sourceRfq,
          rfqRef: draft.sourceRfq,
        },
      });
      load();
      toast(`PO ${draft.poNo} drafted from ${draft.sourceRfq} for L1 vendor ${draft.vendor}.`, 'ok', 10000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create the PO draft', 'warn', 10000);
    } finally {
      setL1Busy(false);
    }
  }

  function qrateForSupplier(view: RfqView | null, supplier: string, boqRef: string, key: 'gst' | 'freight' | 'pay' | 'days' | 'valid'): number | string {
    if (!view || !supplier) return key === 'gst' || key === 'freight' ? 0 : '';
    const term = view.terms.get(supplier);
    if (!term) return key === 'gst' || key === 'freight' ? 0 : '';
    const v = key === 'gst' || key === 'freight' ? Number(term[key]) : String(term[key] ?? '');
    return key === 'gst' || key === 'freight' ? (Number.isFinite(v) ? v : 0) : v;
  }

  async function setTerm(s: string, key: 'pay' | 'days' | 'valid' | 'gst' | 'freight', value: string): Promise<void> {
    if (!rfq) return;
    try {
      const next = mergeTerm(asRows(rfq.data.supTerms), s, key, value);
      await records.update('rfq_registers', rfq.id, { data: { supTerms: next } });
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the terms', 'warn');
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Print formats and CSV export                                       */
  /* ------------------------------------------------------------------ */

  function rfqMeta(): string[] {
    if (!view || !rfq) return [];
    const meta = [
      `RFQ no: ${String(rfq.data.item ?? rfq.ref)}`,
      `Date: ${String(rfq.data.rfqDate ?? '')}`,
      `Last date for quotation: ${fmtDay(rfq.data.dueDate)}`,
      `Source: ${String(rfq.data.prRef ?? '') || 'BOQ'}`,
      `Suppliers: ${view.sups.join(', ') || '—'}`,
    ];
    const site = String(rfq.data.deliverySite ?? '').trim();
    const subj = String(rfq.data.subject ?? '').trim();
    if (subj) meta.splice(4, 0, `Subject: ${subj}`);
    if (site) meta.splice(4, 0, `Delivery site: ${site}`);
    return meta;
  }

  function downloadCsv(name: string, rows: (string | number)[][]): void {
    const csv = rows
      .map((r) =>
        r
          .map((c) => {
            const s = String(c ?? '');
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          })
          .join(','),
      )
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function printTcs(): void {
    if (!view || !rfq) return;
    const crits = criteriaOf(view.cst);
    const marks = marksOf(view.cst);
    const decs = decisionsOf(view.cst);
    const r = view.cst;
    openPrintReport({
      title: 'Technical Comparative Statement',
      sub: `${String(rfq.data.item ?? rfq.ref)} — ${String(rfq.data.remarks ?? '')}`,
      meta: [...rfqMeta(), `Qualifying score: ${String(r?.data.cutoff ?? 60)}%`],
      tables: [
        {
          title: 'Evaluation',
          head: ['Sl', 'Criterion', 'Max', 'Mandatory (min)', ...view.sups],
          aligns: ['left', 'left', 'right', 'left', ...view.sups.map(() => 'right' as const)],
          rows: [
            ...crits.map((c, i) => {
              const row: string[] = [String(i + 1), c.name, String(c.max), c.must ? `Yes (${c.min})` : 'No'];
              for (const s of view.sups) {
                const v = marks.get(s)?.get(c.id);
                row.push(v === undefined ? '-' : String(v));
              }
              return row;
            }),
            ['', 'Total marks', '', '', ...view.sups.map((s) => {
              const x = techResult(view, s);
              return `${x.total} / ${x.max}`;
            })],
            ['', 'Score %', '', '', ...view.sups.map((s) => `${techResult(view, s).pct.toFixed(1)}%`)],
            ['', 'Mandatory criteria', '', '', ...view.sups.map((s) => {
              const x = techResult(view, s);
              return x.fails.length > 0 ? 'Fail' : x.all ? 'Pass' : '-';
            })],
            ['', 'Recommended result', '', '', ...view.sups.map((s) => techResult(view, s).auto)],
            ['', 'Decision', '', '', ...view.sups.map((s) => decs.get(s) ?? 'Pending')],
          ],
        },
      ],
      notes: cleared
        ? `Technical evaluation cleared by ${String(r?.data.clearedBy ?? '')} on ${String(r?.data.clearedOn ?? '')}.${String(r?.data.clearanceRemark ?? '')}`
        : 'Technical clearance pending. Commercial comparison is not released.',
      signatures: ['Prepared by', 'Technical member', 'Approved by'],
    });
  }

  function printCcs(): void {
    if (!view || !rfq) return;
    if (!cleared) {
      toast('Commercial comparison is released only after technical clearance.', 'warn');
      return;
    }
    const Q = [...stats.keys()];
    const terms = view.terms;
    const head = [
      'Sl', 'Item no', 'Description', 'Unit', 'Qty',
      ...(money ? [
        ...Q.flatMap((s) => [`${s} (₹/unit)`, `${s} amount`]),
        'Lowest',
      ] : []),
      'Awarded to',
    ];
    const SUPPLIER_COL_ALIGNS: Array<'left' | 'right'> = ['right', 'right'];
    const aligns: Array<'left' | 'right'> = [
      'left', 'left', 'left', 'left', 'right',
      ...(money ? [...Q.flatMap(() => SUPPLIER_COL_ALIGNS), 'right' as const] : []),
      'left',
    ];
    const lineRows = view.lines.map((l, i) => {
      const b = boqByRef.get(l.boqRef);
      const lo = lowestOf(view, l.boqRef, true);
      const row: string[] = [String(i + 1), l.boqRef, b ? String(b.data.description ?? '') : l.boqRef, b ? String(b.data.unit ?? '') : '', String(l.qty)];
      if (money) {
        for (const s of Q) {
          const v = qrate(view, s, l.boqRef);
          row.push(v > 0 ? inr(v) : '-', v > 0 ? inr(v * l.qty) : '-');
        }
        row.push(lo ? inr(lo.rate) : '-');
      }
      row.push(viewAwards.get(l.boqRef) ?? '');
      return row;
    });
    const tail = head.length;
    const pad = (row: string[]): string[] => {
      while (row.length < tail) row.push('');
      return row;
    };
    const supplierCells = (fn: (s: string) => string): string[] =>
      Q.flatMap((s) => [fn(s), '']);
    openPrintReport({
      title: 'Commercial Comparative Statement',
      sub: `${String(rfq.data.item ?? rfq.ref)} — ${String(rfq.data.remarks ?? '')}`,
      meta: [...rfqMeta(), `Technical clearance: ${String(view.cst?.data.clearedBy ?? '')}, ${String(view.cst?.data.clearedOn ?? '')}`],
      tables: [
        {
          title: 'Landed comparison',
          head,
          aligns,
          rows: [
            ...lineRows,
            ...(money ? [
              pad(['', 'Basic total (₹)', '', '', '', ...supplierCells((s) => inr(stats.get(s)?.basic ?? 0))]),
              pad(['', 'GST', '', '', '', ...supplierCells((s) => `${terms.get(s)?.gst ?? ''}%`)]),
              pad(['', 'Freight & other (₹)', '', '', '', ...supplierCells((s) => inr(Number(terms.get(s)?.freight) || 0))]),
              pad(['', 'Landed total (₹)', '', '', '', ...supplierCells((s) => inr(stats.get(s)?.landed ?? 0))]),
              pad(['', 'Rank', '', '', '', ...supplierCells((s) => (stats.get(s)?.rank ? `L${stats.get(s)?.rank}` : 'Partial'))]),
            ] : []),
          ],
        },
      ],
      notes: money ? `Total of awarded items: ${inr(Math.round(awardedTotal(view, viewAwards) * 100) / 100)}` : '',
      signatures: ['Prepared by', 'Checked by', 'Purchase manager', 'Approved by'],
    });
  }

  function exportTcsCsv(): void {
    if (!view) return;
    const crits = criteriaOf(view.cst);
    const marks = marksOf(view.cst);
    const decs = decisionsOf(view.cst);
    const head = ['Sl', 'Criterion', 'Max', 'Mandatory', 'Min', ...view.sups];
    const rows: (string | number)[][] = [head];
    crits.forEach((c, i) => {
      rows.push([
        i + 1, c.name, c.max, c.must ? 'Yes' : 'No', c.must ? c.min : '',
        ...view.sups.map((s) => {
          const v = marks.get(s)?.get(c.id);
          return v === undefined ? '' : v;
        }),
      ]);
    });
    rows.push(['', 'Total marks', '', '', '', ...view.sups.map((s) => techResult(view, s).total)]);
    rows.push(['', 'Score %', '', '', '', ...view.sups.map((s) => Math.round(techResult(view, s).pct * 10) / 10)]);
    rows.push(['', 'Mandatory', '', '', '', ...view.sups.map((s) => {
      const x = techResult(view, s);
      return x.fails.length > 0 ? 'Fail' : x.all ? 'Pass' : '';
    })]);
    rows.push(['', 'Recommended', '', '', '', ...view.sups.map((s) => techResult(view, s).auto)]);
    rows.push(['', 'Decision', '', '', '', ...view.sups.map((s) => decs.get(s) ?? 'Pending')]);
    rows.push([], [
      cleared ? `Cleared by ${String(view.cst?.data.clearedBy ?? '')} on ${String(view.cst?.data.clearedOn ?? '')}` : 'Technical clearance pending',
    ]);
    downloadCsv(`Technical-${String(view.rfq.data.item ?? view.rfq.ref)}.csv`, rows);
  }

  function exportCcsCsv(): void {
    if (!view || !rfq) return;
    if (!cleared) {
      toast('Commercial comparison is released only after technical clearance.', 'warn');
      return;
    }
    const Q = [...stats.keys()];
    const terms = view.terms;
    const head = [
      'Sl', 'Item No', 'Description', 'Unit', 'Qty',
      ...(money ? ['BOQ Rate', ...Q.flatMap((s) => [`${s} Rate`, `${s} Amount`]), 'Lowest Rate'] : []),
      'Awarded To',
      ...(money ? ['Awarded Amount'] : []),
    ];
    const rows: (string | number)[][] = [
      [String(rfq.data.item ?? rfq.ref)],
      ['COMMERCIAL COMPARATIVE STATEMENT'],
      head,
    ];
    view.lines.forEach((l, i) => {
      const b = boqByRef.get(l.boqRef);
      const lo = lowestOf(view, l.boqRef, true);
      const aw = viewAwards.get(l.boqRef) ?? '';
      const row: (string | number)[] = [
        i + 1, l.boqRef,
        b ? String(b.data.description ?? '') : '',
        b ? String(b.data.unit ?? '') : '',
        l.qty,
      ];
      if (money) {
        row.push(b ? lineRate(b) : '');
        for (const s of Q) {
          const v = qrate(view, s, l.boqRef);
          row.push(v > 0 ? v : '', v > 0 ? Math.round(v * l.qty * 100) / 100 : '');
        }
        row.push(lo ? lo.rate : '');
      }
      row.push(aw);
      if (money) row.push(aw ? Math.round(qrate(view, aw, l.boqRef) * l.qty * 100) / 100 : '');
      rows.push(row);
    });
    if (money) {
      const supplierCells = (fn: (s: string) => string | number): (string | number)[] =>
        Q.flatMap((s) => [fn(s), '']);
      rows.push(['', 'Basic total', '', '', '', '', ...supplierCells((s) => stats.get(s)?.basic ?? 0), '', '', '']);
      rows.push(['', 'GST %', '', '', '', '', ...supplierCells((s) => Number(terms.get(s)?.gst) || 0), '', '', '']);
      rows.push(['', 'Freight', '', '', '', '', ...supplierCells((s) => Number(terms.get(s)?.freight) || 0), '', '', '']);
      rows.push(['', 'Landed total', '', '', '', '', ...supplierCells((s) => Math.round((stats.get(s)?.landed ?? 0) * 100) / 100), '', '', '']);
      rows.push(['', 'Rank', '', '', '', '', ...supplierCells((s) => (stats.get(s)?.rank ? `L${stats.get(s)?.rank}` : 'Partial')), '', '', '']);
      rows.push(['', 'Total of awarded items', '', '', '', '', '', '', '', Math.round(awardedTotal(view, viewAwards) * 100) / 100]);
      rows.push(['', 'Amount in words', '', '', '', '', '', '', '', rupeesInWords(Math.round(awardedTotal(view, viewAwards) * 100) / 100)]);
    }
    downloadCsv(`Commercial-${String(rfq.data.item ?? rfq.ref)}.csv`, rows);
  }

  /* ------------------------------------------------------------------ */
  /*  Render                                                             */
  /* ------------------------------------------------------------------ */

  const ctx = {
    view,
    cleared,
    stats,
    viewAwards,
    boqByRef,
    rfqs,
    selId,
    onSelect: selectRfq,
    cstView,
    setCstView,
    onMark: (s: string, c: string, v: number | null) => {
      void saveCst((d) => {
        d.marks = mergeMark(d.marks, s, c, v);
        if (typeof console !== 'undefined') {
          console.log('[onMark]', s, c, '=>', v);
        }
      });
    },
    onCstField,
    onDecision: (s: string, v: string, rm: string) => {
      void saveCst((d) => {
        d.decision = mergeDecide(d.decision, s, v, rm);
      });
    },
    onApplyRecommended: () => void applyRecommended(),
    onAddCriterion: () => void addCriterion(),
    onRemoveCriterion: (id: string) => void removeCriterion(id),
    onClear: () => void clearTech(),
    onReopen: () => void reopenTech(),
    onAward: (b: string, s: string) => void applyAward(b, s),
    onAwardAll: (m: 'lowest') => void awardAll(m),
    onAwardL1: () => void awardAll('l1'),
    onCreatePos: () => void createPos(),
    onCreateL1Po: () => void createPoL1(),
    l1Busy,
    onUpdateBoq: () => void updateBoqRates(),
    onTerm: (s: string, k: 'pay' | 'days' | 'valid' | 'gst' | 'freight', v: string) => void setTerm(s, k, v),
    onOpenRfq,
    money,
    onPrintTcs: printTcs,
    onPrintCcs: printCcs,
    onCsvTcs: exportTcsCsv,
    onCsvCcs: exportCcsCsv,
  };

  if (loadErr) return <Notice>{loadErr}</Notice>;

  if (rfqs.length === 0) {
    return (
      <Panel title="Comparative statement">
        <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
          No RFQs yet. Raise one on the RFQ tab, invite the suppliers and record their quotes —
          the comparative statement is built from that.
        </p>
        {onOpenRfq ? <div className="mt-3"><Button variant="primary" onClick={onOpenRfq}>Go to RFQ</Button></div> : null}
      </Panel>
    );
  }

  return (
    <div className="space-y-4">
      {/* RFQ selector + tech state */}
      <Panel title="RFQ" bodyless>
        <div className="flex flex-wrap items-center gap-2 p-3">
          <select
            className={INP}
            style={{ ...INP_STYLE, marginTop: 0, minWidth: 320 }}
            value={selId}
            onChange={(e) => selectRfq(e.target.value)}
          >
            {rfqs.map((r) => (
              <option key={r.id} value={r.id}>
                {String(r.data.item ?? r.ref)} — {String(r.data.dueDate ?? '').trim() ? `due ${fmtDay(r.data.dueDate)}` : String(r.data.remarks ?? '')}
              </option>
            ))}
          </select>
          {view ? <Chip tone={TECH_TONE[techState(view)] ?? 'mute'}>{techState(view)}</Chip> : null}
          {onOpenRfq ? <Button variant="primary" onClick={onOpenRfq}>Open RFQ</Button> : null}
        </div>
      </Panel>

      {view ? (
        <>
          {/* the desk's three-step strip */}
          <Panel bodyless>
            <div className="flex flex-wrap gap-2 p-3">
              {[
                ['1. Technical evaluation', ctx.cleared ? 'Done' : marksOf(view.cst).size > 0 ? 'In progress' : 'Not started', ctx.cleared ? 'ok' : 'warn'],
                ['2. Technical clearance', ctx.cleared ? 'Cleared' : 'Pending', ctx.cleared ? 'ok' : 'warn'],
                ['3. Commercial comparison', ctx.cleared ? 'Open' : 'Locked', ctx.cleared ? 'ok' : 'bad'],
              ].map(([label, state, tone]) => (
                <div
                  key={String(label)}
                  className="flex min-w-[180px] flex-1 items-center justify-between rounded px-3 py-2 text-[12.5px]"
                  style={{ ...CELL_BORDER, background: 'var(--panel)' }}
                >
                  <b>{String(label)}</b>
                  <Chip tone={(tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'bad') as ChipTone}>{String(state)}</Chip>
                </div>
              ))}
            </div>
          </Panel>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant={ctx.cstView === 'tech' ? 'primary' : 'small'} onClick={() => ctx.setCstView('tech')}>
              Technical comparison
            </Button>
            <Button variant={ctx.cstView === 'comm' ? 'primary' : 'small'} onClick={() => ctx.setCstView('comm')}>
              Commercial comparison{ctx.cleared ? '' : ' (locked)'}
            </Button>
            <span className="flex-1" />
            <Button variant="small" onClick={ctx.onPrintTcs}>Print technical</Button>
            <Button variant="small" onClick={ctx.onCsvTcs}>Technical CSV</Button>
            <Button variant="small" disabled={!ctx.cleared} onClick={ctx.onPrintCcs}>Print commercial</Button>
            <Button variant="small" disabled={!ctx.cleared} onClick={ctx.onCsvCcs}>Commercial CSV</Button>
          </div>

          {ctx.cstView === 'tech' ? (
            <TechView ctx={ctx} />
          ) : ctx.cleared ? (
            <CommView ctx={ctx} />
          ) : (
            <Panel title="Commercial comparison is locked">
              <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
                Complete and clear the technical evaluation first. Only the qualified suppliers are compared on price.
              </p>
              <div className="mt-3 flex gap-2">
                <Button variant="primary" onClick={() => ctx.setCstView('tech')}>Go to technical evaluation</Button>
              </div>
            </Panel>
          )}
        </>
      ) : null}
    </div>
  );
}

/* ================================================================== */
/*  Technical view                                                   */
/* ================================================================== */

interface Ctx {
  view: RfqView | null;
  cleared: boolean;
  stats: Map<string, SupplierStats>;
  viewAwards: Map<string, string>;
  boqByRef: Map<string, RecordRow>;
  rfqs: RecordRow[];
  selId: string;
  onSelect: (id: string, comm?: boolean) => void;
  cstView: 'tech' | 'comm';
  setCstView: (v: 'tech' | 'comm') => void;
  onMark: (s: string, c: string, v: number | null) => void;
  onCstField: (key: string, value: string | boolean) => void;
  onDecision: (s: string, v: string, rm: string) => void;
  onApplyRecommended: () => void;
  onAddCriterion: () => void;
  onRemoveCriterion: (id: string) => void;
  onClear: () => void;
  onReopen: () => void;
  onAward: (b: string, s: string) => void;
  onAwardAll: (m: 'lowest') => void;
  onAwardL1: () => void;
  onCreatePos: () => void;
  /* 3.1: the L1 draft, opened from the top of the commercial comparison. */
  onCreateL1Po: () => void;
  l1Busy: boolean;
  onUpdateBoq: () => void;
  onTerm: (s: string, key: 'pay' | 'days' | 'valid' | 'gst' | 'freight', value: string) => void;
  onOpenRfq?: () => void;
  /** Execution lens: money cells stay hidden (rates, amounts, totals). */
  money: boolean;
  onPrintTcs: () => void;
  onPrintCcs: () => void;
  onCsvTcs: () => void;
  onCsvCcs: () => void;
}

function TechView({ ctx }: { ctx: Ctx }) {
  const view = ctx.view;
  if (!view) return null;
  const checks = clearChecks(view);
  const checksOpen = checks.some((c) => !c.ok);
  const crits = criteriaOf(view.cst);
  const decs = decisionsOf(view.cst);
  const rmks = remarksOf(view.cst);
  const locked = ctx.cleared;

  // Local state for text fields so blur saves don't cause a reload that
  // fights the controlled input.
  const [localClearedBy, setLocalClearedBy] = useState(String(view.cst?.data.clearedBy ?? ''));
  const [localClearanceRemark, setLocalClearanceRemark] = useState(String(view.cst?.data.clearanceRemark ?? ''));

  // Reset local text fields when the server data changes (different RFQ).
  useEffect(() => {
    setLocalClearedBy(String(view.cst?.data.clearedBy ?? ''));
    setLocalClearanceRemark(String(view.cst?.data.clearanceRemark ?? ''));
  }, [String(view.cst?.data.clearedBy ?? ''), String(view.cst?.data.clearanceRemark ?? '')]);

  // Stable key for the marks map so we can detect real changes only.
  const marksKey = useMemo(() => {
    const raw = view.cst?.data?.marks;
    if (!Array.isArray(raw)) return '';
    return raw.map((m: any) => `${m.s}:${m.c}:${m.v}`).join('|');
  }, [view.cst?.data?.marks]);

  // Local draft for marks — updates immediately on every keystroke, saved to
  // backend only on blur. Initialised from server data; only reset when the
  // server marks actually change (different RFQ or explicit reload).
  const [localMarks, setLocalMarks] = useState<Record<string, Record<string, number | null>>>(() => {
    const m: Record<string, Record<string, number | null>> = {};
    for (const [sup, byC] of marksOf(view.cst).entries()) {
      m[sup] = {};
      for (const [cid, v] of byC.entries()) m[sup][cid] = v;
    }
    return m;
  });

  // Reset local marks only when server marks genuinely change (different RFQ).
  const prevKey = useRef(marksKey);
  useEffect(() => {
    if (marksKey !== prevKey.current) {
      prevKey.current = marksKey;
      setLocalMarks(() => {
        const m: Record<string, Record<string, number | null>> = {};
        for (const [sup, byC] of marksOf(view.cst).entries()) {
          m[sup] = {};
          for (const [cid, v] of byC.entries()) m[sup][cid] = v;
        }
        return m;
      });
    }
  }, [marksKey, view.cst]);

  const markInput = (s: string, c: CstCriterion) => {
    const v = localMarks[s]?.[c.id] ?? marksOf(view.cst).get(s)?.get(c.id);
    const bad = v !== undefined && c.must && v !== null && v < c.min;
    return (
      <input
        inputMode="decimal"
        className="num px-1.5 py-1 text-right text-[12.5px]"
        style={{
          width: 64,
          border: `1px solid ${bad ? 'var(--danger)' : 'var(--line)'}`,
          background: 'var(--panel)',
          color: bad ? 'var(--danger)' : undefined,
        }}
        value={v === undefined || v === null ? '' : String(v)}
        disabled={locked}
        onChange={(e) => {
          const raw = e.target.value.trim();
          setLocalMarks((prev) => {
            const next = { ...prev };
            if (!next[s]) next[s] = {};
            next[s] = { ...next[s] };
            next[s][c.id] = raw === '' ? null : Math.max(0, Math.min(Number(raw) || 0, c.max));
            return next;
          });
        }}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          const finalV = raw === '' ? null : Math.max(0, Math.min(Number(raw) || 0, c.max));
          ctx.onMark(s, c.id, finalV);
          setLocalMarks((prev) => {
            const next = { ...prev };
            if (!next[s]) next[s] = {};
            next[s] = { ...next[s] };
            next[s][c.id] = finalV;
            return next;
          });
        }}
      />
    );
  };

  return (
    <div className="space-y-4">
      {view.sups.length === 0 ? (
        <Notice>
          No suppliers invited on this RFQ yet. Use <b>Open RFQ</b> → Edit items, invite the suppliers and record
          their quote terms; the grids build from that.
        </Notice>
      ) : null}

      {/* criteria */}
      <Panel title="Evaluation criteria" bodyless>
        <div className="overflow-x-auto p-3">
          <table className="w-full min-w-[620px] border-collapse text-[12.5px]">
            <thead style={{ background: 'var(--panel-2)' }}>
              <tr>
                {['Criterion', 'Max marks', 'Mandatory', 'Minimum marks', ''].map((h, i) => (
                  <th key={i} className="px-2 py-1 text-left" style={TH_STYLE}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {crits.map((c) => (
                <tr key={c.id}>
                  <td className="px-2 py-1" style={CELL_BORDER}>
                    <input
                      className="w-full bg-transparent outline-none"
                      style={{ minWidth: 220 }}
                      value={c.name}
                      disabled={locked}
                      onChange={() => {}}
                      onBlur={(e) => ctx.onCstField('criterionName:' + c.id, e.target.value)}
                    />
                  </td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>
                    <input
                      inputMode="decimal"
                      className="num w-[70px] bg-transparent text-right outline-none"
                      value={String(c.max)}
                      disabled={locked}
                      onChange={() => {}}
                      onBlur={(e) => ctx.onCstField('criterionMax:' + c.id, e.target.value)}
                    />
                  </td>
                  <td className="px-2 py-1" style={CELL_BORDER}>
                    <input
                      type="checkbox"
                      checked={c.must}
                      disabled={locked}
                      onChange={(e) => ctx.onCstField('criterionMust:' + c.id, e.target.checked)}
                    />
                  </td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>
                    <input
                      inputMode="decimal"
                      className="num w-[70px] bg-transparent text-right outline-none"
                      value={String(c.min)}
                      disabled={locked}
                      onChange={() => {}}
                      onBlur={(e) => ctx.onCstField('criterionMin:' + c.id, e.target.value)}
                    />
                  </td>
                  <td className="px-2 py-1 text-right" style={CELL_BORDER}>
                    {!locked ? (
                      <button
                        type="button"
                        className="text-[12px]"
                        style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}
                        onClick={() => ctx.onRemoveCriterion(c.id)}
                      >
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Qualifying score (%)
              <input
                inputMode="decimal"
                className={INP}
                style={{ ...INP_STYLE, width: 120, marginTop: 2 }}
                value={String(view.cst?.data.cutoff ?? 60)}
                disabled={locked}
                onChange={() => {}}
                onBlur={(e) => ctx.onCstField('cutoff', e.target.value)}
              />
            </label>
            {!locked ? <Button variant="small" onClick={ctx.onAddCriterion}>Add criterion</Button> : null}
            <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
              A supplier qualifies when every mandatory criterion reaches its minimum marks and the total score reaches
              the qualifying score.
            </span>
          </div>
        </div>
      </Panel>

      {/* marks grid */}
      <Panel title="Technical comparison" bodyless>
        <div className="overflow-x-auto p-3">
          <table className="w-full border-collapse text-[12.5px]" style={{ minWidth: 420 + view.sups.length * 130 }}>
            <thead style={{ background: 'var(--panel-2)' }}>
              <tr>
                <th className="px-2 py-1 text-left" style={TH}>Criterion</th>
                <th className="px-2 py-1 text-right" style={TH}>Max</th>
                {view.sups.map((s) => (
                  <th key={s} className="num px-2 py-1 text-right" style={TH}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {crits.map((c) => (
                <tr key={c.id}>
                  <td className="px-2 py-1" style={CELL_BORDER}>
                    {c.name}
                    {c.must ? <Chip tone="warn">Mandatory, min {c.min}</Chip> : null}
                  </td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{c.max}</td>
                  {view.sups.map((s) => (
                    <td key={s} className="px-1 py-1 text-right" style={CELL_BORDER}>
                      {markInput(s, c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot style={{ background: 'var(--panel-2)' }}>
              <FootRow label="Total marks" view={view} cells={(s) => {
                const x = techResult(view, s);
                return `${x.total} / ${x.max}`;
              }} />
              <FootRow label="Score" view={view} cells={(s) => `${techResult(view, s).pct.toFixed(1)}%`} />
              <FootRow label="Mandatory criteria" view={view} cells={(s) => {
                const x = techResult(view, s);
                return x.fails.length > 0 ? 'Fail' : x.all ? 'Pass' : '-';
              }} />
              <FootRow label="Recommended result" view={view} cells={(s) => techResult(view, s).auto} chip={(s) => {
                const tones: Record<string, ChipTone> = { Qualified: 'ok', 'Not qualified': 'bad', Incomplete: 'warn' };
                return tones[techResult(view, s).auto] ?? 'mute';
              }} />
              <FootRow label="Decision" view={view} action={(s) => (
                <select
                  className="w-[130px] rounded px-1.5 py-1 text-[12.5px] outline-none"
                  style={{ ...INP_STYLE, marginTop: 0 }}
                  value={decs.get(s) ?? ''}
                  disabled={locked}
                  onChange={(e) => ctx.onDecision(s, e.target.value, rmks.get(s) ?? '')}
                >
                  <option value="">Pending</option>
                  <option>Qualified</option>
                  <option>Disqualified</option>
                </select>
              )} />
              <FootRow label="Remarks" view={view} action={(s) => (
                <input
                  className="w-[160px] rounded px-1.5 py-1 text-[12.5px] outline-none"
                  style={INP_STYLE}
                  value={rmks.get(s) ?? ''}
                  disabled={locked}
                  placeholder="required when you override"
                  onBlur={(e) => ctx.onDecision(s, decs.get(s) ?? '', e.target.value)}
                />
              )} />
            </tfoot>
          </table>
        </div>
      </Panel>

      {/* clearance */}
      {ctx.cleared ? (
        <Panel title="Technical evaluation cleared">
          <div className="text-[13px]">
            <p className="m-0">
              Cleared by <b>{String(view.cst?.data.clearedBy ?? '')}</b> on <b>{fmtDay(view.cst?.data.clearedOn)}</b>.
              {String(view.cst?.data.clearanceRemark ?? '') ? ` ${String(view.cst?.data.clearanceRemark)}` : ''}
            </p>
            <p className="mt-1 mb-0 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              Qualified for commercial comparison: <b>{view.sups.filter((s) => decs.get(s) === 'Qualified').join(', ') || '—'}</b>.
            </p>
          </div>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={() => ctx.setCstView('comm')}>Go to commercial comparison</Button>
            <Button variant="small" onClick={ctx.onReopen}>Reopen technical evaluation</Button>
          </div>
        </Panel>
      ) : (
        <Panel title="Technical clearance">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button variant="small" onClick={ctx.onApplyRecommended}>Apply recommended decisions</Button>
            <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Fills the Decision row from the recommended result. Edit any decision and give a remark.
            </span>
          </div>
          <div className="grid gap-1">
            {checks.map((c) => (
              <div key={c.label} className="flex items-baseline gap-2 text-[12.5px]">
                <Chip tone={c.ok ? 'ok' : 'warn'}>{c.ok ? 'Done' : 'Open'}</Chip>
                <span>
                  {c.label}
                  {c.ok || !c.detail ? '' : ` — ${c.detail}`}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Cleared by (name and designation)
              <input
                className={INP}
                style={INP_STYLE}
                value={localClearedBy}
                placeholder="e.g. R. Patil, Project Manager"
                onChange={(e) => setLocalClearedBy(e.target.value)}
                onBlur={(e) => ctx.onCstField('clearedBy', e.target.value)}
              />
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Clearance remarks
              <input
                className={INP}
                style={INP_STYLE}
                value={localClearanceRemark}
                onChange={(e) => setLocalClearanceRemark(e.target.value)}
                onBlur={(e) => ctx.onCstField('clearanceRemark', e.target.value)}
              />
            </label>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button variant="primary" disabled={checksOpen || locked} onClick={ctx.onClear}>
              Clear technical evaluation
            </Button>
            <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Commercial comparison opens only after this step.
            </span>
          </div>
        </Panel>
      )}
    </div>
  );

  function FootRow({ label, view: v, cells, chip, action }: {
    label: string;
    view: RfqView;
    cells?: (s: string) => string;
    chip?: (s: string) => ChipTone;
    action?: (s: string) => ReactNode;
  }) {
    return (
      <tr>
        <td colSpan={2} className="num px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{label}</td>
        {v.sups.map((s) => (
          <td key={s} className="px-1 py-1 text-right" style={CELL_BORDER}>
            {action ? action(s) : chip ? <Chip tone={chip(s)}>{cells?.(s) ?? ''}</Chip> : cells?.(s) ?? ''}
          </td>
        ))}
      </tr>
    );
  }
}

/* ================================================================== */
/*  Commercial view                                                  */
/* ================================================================== */

function CommView({ ctx }: { ctx: Ctx }) {
  const view = ctx.view;
  if (!view) return null;
  const money = ctx.money;
  const Q = [...ctx.stats.keys()];
  const terms = view.terms;
  const l1 = l1Of(ctx.stats);
  const outside = view.sups.filter((s) => !Q.includes(s));

  const fixedRows: Array<{ label: string; fn: (s: string) => string; bold?: boolean }> = [
    ...(money ? [{ label: 'Basic total', fn: (s: string) => inr(ctx.stats.get(s)?.basic ?? 0) }] : []),
    ...(money ? [{
      label: 'Against BOQ rate',
      fn: (s: string) => {
        const x = ctx.stats.get(s);
        if (!x || x.boqBase <= 0) return '—';
        return `${x.vsBoqPct > 0 ? '+' : ''}${x.vsBoqPct.toFixed(1)}%`;
      },
    }] : []),
    ...(money ? [{ label: 'GST amount', fn: (s: string) => inr(ctx.stats.get(s)?.gstAmt ?? 0) }] : []),
    ...(money ? [{ label: 'Landed total', fn: (s: string) => inr(ctx.stats.get(s)?.landed ?? 0), bold: true }] : []),
    { label: 'Rank', fn: (s) => (ctx.stats.get(s)?.rank ? `L${ctx.stats.get(s)?.rank}` : 'Partial quote') },
  ];

  const termRowsDef: Array<{ label: string; key: 'pay' | 'days' | 'valid' | 'gst' | 'freight' }> = [
    { label: 'Payment terms', key: 'pay' },
    { label: 'Delivery (days)', key: 'days' },
    { label: 'Validity (days)', key: 'valid' },
    { label: 'GST (%)', key: 'gst' },
    ...(money ? [{ label: 'Freight & other (₹)', key: 'freight' as const }] : []),
  ];

  return (
    <Panel title="Commercial comparison" bodyless>
      <div className="flex flex-wrap items-center gap-2 p-3">
        {money ? (
          <>
            <Button variant="small" onClick={() => ctx.onAwardAll('lowest')}>Award lowest per item</Button>
            <Button variant="small" onClick={ctx.onAwardL1}>Award all to L1{l1 ? ` (${l1})` : ''}</Button>
            <Button variant="small" onClick={ctx.onCreatePos}>Create POs from awards</Button>
            <Button variant="small" disabled={ctx.l1Busy} onClick={ctx.onCreateL1Po}>Create PO to L1</Button>
            <Button variant="small" onClick={ctx.onUpdateBoq}>Update BOQ rates from awards</Button>
          </>
        ) : null}
        <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Compared on {Q.length} qualified supplier{Q.length === 1 ? '' : 's'}.
          {outside.length > 0 ? ` Not compared (disqualified): ${outside.join(', ')}.` : ''}
          {l1 ? ` L1: ${l1}.` : ''}
          {money ? ` Total of awarded items: ${inr(Math.round(awardedTotal(view, ctx.viewAwards) * 100) / 100)}.` : ''}
        </span>
      </div>
      <div className="overflow-x-auto p-3 pt-0">
        <table className="w-full border-collapse text-[12.5px]" style={{ minWidth: 700 + Q.length * 110 }}>
          <thead style={{ background: 'var(--panel-2)' }}>
            <tr>
              <th className="px-2 py-1 text-left" style={TH}>Item no</th>
              <th className="px-2 py-1 text-left" style={{ ...TH, minWidth: 200 }}>Description</th>
              <th className="px-2 py-1 text-left" style={TH}>Unit</th>
              <th className="px-2 py-1 text-right" style={TH}>Qty</th>
              {money ? <th className="px-2 py-1 text-right" style={TH}>BOQ rate</th> : null}
              {money ? Q.map((s) => (
                <th key={s} className="num px-2 py-1 text-right" style={TH}>{s}</th>
              )) : null}
              {money ? <th className="px-2 py-1 text-right" style={TH}>Lowest</th> : null}
              <th className="px-2 py-1 text-left" style={TH}>Award to</th>
              {money ? <th className="px-2 py-1 text-right" style={TH}>Awarded amount</th> : null}
            </tr>
          </thead>
          <tbody>
            {view.lines.map((l) => {
              const b = ctx.boqByRef.get(l.boqRef);
              const lo = lowestOf(view, l.boqRef, true);
              const sid = ctx.viewAwards.get(l.boqRef) ?? '';
              return (
                <tr key={l.boqRef}>
                  <td className="num px-2 py-1" style={CELL_BORDER}>{l.boqRef}</td>
                  <td className="px-2 py-1" style={CELL_BORDER}>{b ? String(b.data.description ?? '') : l.boqRef}</td>
                  <td className="px-2 py-1" style={CELL_BORDER}>{b ? String(b.data.unit ?? '') : ''}</td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{qtyf(l.qty)}</td>
                  {money ? <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{b ? inr(lineRate(b)) : '—'}</td> : null}
                  {money ? Q.map((s) => {
                    const v = qrate(view, s, l.boqRef);
                    const isLo = lo !== null && v === lo.rate && v > 0;
                    return (
                      <td
                        key={s}
                        className="num px-2 py-1 text-right"
                        style={{
                          ...CELL_BORDER,
                          background: isLo ? 'var(--panel-2)' : undefined,
                          color: isLo ? 'var(--ok, #16a34a)' : undefined,
                          fontWeight: isLo ? 700 : undefined,
                        }}
                      >
                        {v > 0 ? inr(v) : '—'}
                      </td>
                    );
                  }) : null}
                  {money ? <td className="num px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{lo ? inr(lo.rate) : '—'}</td> : null}
                  <td className="px-2 py-1" style={CELL_BORDER}>
                    <select
                      className="w-[150px] rounded px-1.5 py-1 text-[12.5px] outline-none"
                      style={INP_STYLE}
                      value={sid}
                      onChange={(e) => ctx.onAward(l.boqRef, e.target.value)}
                    >
                      <option value="">—</option>
                      {Q.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </td>
                  {money ? (
                    <td className="num px-2 py-1 text-right" style={CELL_BORDER}>
                      {sid ? inr(qrate(view, sid, l.boqRef) * l.qty) : ''}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
          <tfoot style={{ background: 'var(--panel-2)' }}>
            {fixedRows.map((fr) => (
              <tr key={fr.label}>
                <td colSpan={money ? 5 : 3} className="num px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{fr.label}</td>
                {money ? Q.map((s) => (
                  <td key={s} className="num px-2 py-1 text-right" style={{ ...CELL_BORDER, fontWeight: fr.bold ? 700 : undefined }}>
                    {fr.fn(s)}
                  </td>
                )) : null}
                <td colSpan={money ? 3 : 1} style={CELL_BORDER} />
              </tr>
            ))}
            {termRowsDef.map((tr) => (
              <tr key={tr.key}>
                <td colSpan={money ? 5 : 3} className="num px-2 py-1 text-right" style={CELL_BORDER}>{tr.label}</td>
                {money ? Q.map((s) => (
                  <td key={s} className="px-2 py-1 text-right" style={CELL_BORDER}>
                    <input
                      inputMode="decimal"
                      className="num w-[88px] rounded px-1 text-right text-[12px] outline-none"
                      style={TERM_INPUT}
                      value={terms.get(s)?.[tr.key] ?? ''}
                      placeholder={tr.key === 'gst' ? '0' : ''}
                      onBlur={(e) => ctx.onTerm(s, tr.key, e.target.value)}
                    />
                  </td>
                )) : null}
                <td colSpan={money ? 3 : 2} style={CELL_BORDER} />
              </tr>
            ))}
          </tfoot>
        </table>
        <p className="mt-2 mb-0 text-[12px]" style={{ color: 'var(--muted)' }}>
          Ranking uses the landed total (basic plus GST plus freight) of suppliers who quoted every item. A supplier with
          a partial quote is shown but not ranked.
        </p>
      </div>
    </Panel>
  );
}
