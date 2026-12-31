import { linesOfRfq, l1Of, qrate, supplierContact, type RfqView, type SupplierStats } from '@/lib/comparative';
import { STANDARD_PO_TERMS, clausesFromTerms, termsFromClauses } from '@/lib/po-terms';
import { rupeesInWords } from '@/lib/amount-words';
import type { RecordRow } from '@/lib/types';

/**
 * Spec 3.2/7 — the PO drafts pulled from the RFQ and the L1 vendor's
 * quotation.
 *
 * Spec 7: one purchase order per awarded item.
 *   vendor, contact, phone, terms, delivery site
 *        shared by every order of the RFQ, stamped once on the build
 *   PO number        the next N numbers in the series PO-<year>-NNN
 *   items & rates    one awarded BOQ line per order, the rate locked from
 *                    the L1 quotation (4.2)
 *   values          per order, and the whole-RFQ landed total on the
 *                    build (4.3: the on-screen figures and the print)
 *
 * Spec 4 completes each order:
 *   4.1  vendor GSTIN and address come off the vendor master row, and the
 *        purchase section fills remarks before issue; the company GSTIN is
 *        not on the row — it is entered in the Print and export tab and
 *        printed onto every PO.
 *   4.2  a line with quantity 0 is left out; rates stay fixed, a corrected
 *        rate goes back into the RFQ.
 *   4.3  basic, GST, freight and the total are calculated on screen, and
 *        the total is written in words in lakh and crore.
 *   4.4  the name of the person issuing the order is typed before issue.
 */

/** One awarded item of the RFQ, with the L1 rate locked in. */
export interface L1PoLine {
  boqRef: string;
  desc: string;
  qty: string;
  rate: string;
}

/** One purchase order = one awarded item of the RFQ. */
export interface L1PoDraft {
  poNo: string;
  /** The order's single item, `BOQ ref · description` — the row's title. */
  item: string;
  /** The item's quantity (also the row's `qty` field). */
  itemQty: string;
  /** Seed rows: one row per order — the item, quantity, rate. */
  lines: L1PoLine[];
  vendor: string;
  vendorGstin: string;
  vendorAddress: string;
  contact: string;
  phone: string;
  paymentTerms: string;
  gstPct: string;
  /** This order's freight share (the RFQ's freight split across its items), ₹. */
  freight: string;
  deliveryDays: string;
  deliveryDate: string;
  deliverySite: string;
  /** This order's landed value in ₹L (item + GST + freight share), 4.3. */
  value: string;
  /** This order's totals (4.3), in rupees. */
  basic: number;
  gstAmt: number;
  total: number;
  totalWords: string;
  /** The RFQ's terms block — shared by every order of the RFQ (5.x). */
  terms: string;
  remarks: string;
  issuedBy: string;
  /** The RFQ the draft came from — shown on the draft's source strip. */
  sourceRfq: string;
}

/** The shared RFQ stamp: everything that is the same on every order. */
export interface L1PoBuild {
  l1: string;
  vendorGstin: string;
  vendorAddress: string;
  contact: string;
  phone: string;
  paymentTerms: string;
  gstPct: string;
  deliveryDays: string;
  deliveryDate: string;
  deliverySite: string;
  terms: string;
  sourceRfq: string;
  /** The whole-RFQ landed total (basic + GST + freight) — the 4.3 figure
   *  the desk's totals strip and the RFQ-level print carry. */
  total: number;
  totalWords: string;
  lines: L1PoLine[];
  /** One draft per awarded item, numbers running on in sequence. */
  drafts: L1PoDraft[];
}

/** "Next number in the series PO-year-serial, e.g. PO-2026-001". */
export function nextPoNo(pos: RecordRow[]): string {
  const year = new Date().getFullYear();
  let n = 0;
  for (const r of pos) {
    const m = /^PO-(\d{4})-(\d+)$/.exec(String(r.data.poNo ?? ''));
    if (m && Number(m[1]) === year) n = Math.max(n, Number(m[2]));
  }
  return `PO-${year}-${String(n + 1).padStart(3, '0')}`;
}

/**
 * One draft as a purchase_orders row: seed fields only. The on-screen
 * extras (basic, gstAmt, total, totalWords, sourceRfq, itemQty) stay out
 * of the saved record — they are recalculated on the screen and on the print.
 */
export function poDraftData(d: L1PoDraft): Record<string, unknown> {
  return {
    poNo: d.poNo,
    item: d.item,
    qty: d.itemQty,
    vendor: d.vendor,
    vendorGstin: d.vendorGstin,
    vendorAddress: d.vendorAddress,
    contact: d.contact,
    phone: d.phone,
    paymentTerms: d.paymentTerms,
    gstPct: d.gstPct,
    freight: d.freight,
    deliveryDays: d.deliveryDays,
    deliveryDate: d.deliveryDate,
    deliverySite: d.deliverySite,
    value: d.value,
    terms: d.terms,
    remarks: d.remarks,
    issuedBy: d.issuedBy,
    lines: d.lines,
    // purchase_orders requires status + serviceLine on create (field
    // defaults are NOT applied at create time) — send them explicitly.
    serviceLine: 'EPC',
    status: 'Draft',
  };
}

/** The vendor master row the L1 vendor sits on, matched by name. */
function vendorRow(vendors: RecordRow[] | undefined, name: string): RecordRow | undefined {
  if (!vendors || !name) return undefined;
  return vendors.find((v) => String(v.data.vendor ?? '').trim() === name);
}

/**
 * 7: one purchase order per awarded item of the RFQ, the L1 vendor, all
 *  stamped with the same delivery terms. null when no supplier quotes
 *  every item or nothing is awarded.
 */
export function buildL1PoDrafts(args: {
  rfq: RecordRow;
  view: RfqView;
  stats: Map<string, SupplierStats>;
  boqByRef: Map<string, RecordRow>;
  /** Project names (the delivery-site fallback when the RFQ carries no site). */
  projectSites: string[];
  /** Existing purchase_orders rows — the PO-number series counts from these. */
  pos: RecordRow[];
  /** Vendor master rows — 4.1: GSTIN and registered address come off the row. */
  vendors?: RecordRow[];
  /** 5.2: the saved default terms (company_profile.defaultTerms); the nine
   *  standard terms when absent. A new build always starts from a full list. */
  defaultTerms?: string;
}): L1PoBuild | null {
  const { rfq, view, stats, boqByRef, projectSites, pos, vendors, defaultTerms } = args;
  const l1 = l1Of(stats);
  if (!l1) return null;
  const c = supplierContact(rfq, l1);
  const t = view.terms.get(l1) ?? {};
  const deliveryDays = Number(t.days) > 0 ? Number(t.days) : 15;
  // Delivery = PO date (today) + the L1 vendor's quoted delivery days; 15 when
  // none quoted. Local date pieces — toISOString() would shift the day at UTC+5:30.
  const today = new Date();
  const dd = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  dd.setDate(dd.getDate() + deliveryDays);
  const deliveryDate = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, '0')}-${String(dd.getDate()).padStart(2, '0')}`;
  // Items and quantities from the RFQ lines; the rate locks in from the L1 quote.
  // 4.2: an item with quantity 0 is left out of the orders.
  const lines: L1PoLine[] = linesOfRfq(rfq)
    .map((l) => ({
      boqRef: l.boqRef,
      desc: String(boqByRef.get(l.boqRef)?.data.description ?? l.boqRef),
      qty: String(l.qty),
      rate: String(qrate(view, l1, l.boqRef) || ''),
    }))
    .filter((l) => l.rate !== '' && Number(l.qty) > 0);
  if (lines.length === 0) return null;
  const gstPct = Number(t.gst) || 0;
  const freight = Number(t.freight) || 0;
  // The whole-RFQ landed total (4.3): every item, its GST, the RFQ's freight.
  const basic = lines.reduce((s, l) => s + Number(l.qty) * Number(l.rate), 0);
  const gstAmt = (basic * gstPct) / 100;
  const total = basic + gstAmt + freight;
  const rfqFreightPerItem = lines.length > 0 ? freight / lines.length : 0;
  const deliverySite = String(rfq.data.deliverySite ?? '').trim() || (projectSites.length === 1 ? projectSites[0] : '');
  const vm = vendorRow(vendors, l1);
  // 5.2: the saved default terms when present, else the nine standard
  // terms. Renumbered so each order's copy is the numbered clause list (5.1).
  const terms = termsFromClauses(clausesFromTerms(String(defaultTerms ?? '')).length
    ? clausesFromTerms(String(defaultTerms ?? ''))
    : STANDARD_PO_TERMS);
  // 7: one order per item, numbers running on — PO-2026-012, -013, …
  let seq = 0;
  for (const r of pos) {
    const m = /^PO-(\d{4})-(\d+)$/.exec(String(r.data.poNo ?? ''));
    if (m && Number(m[1]) === today.getFullYear()) seq = Math.max(seq, Number(m[2]));
  }
  const drafts: L1PoDraft[] = lines.map((l) => {
    seq += 1;
    const poNo = `PO-${today.getFullYear()}-${String(seq).padStart(3, '0')}`;
    const itemBasic = Number(l.qty) * Number(l.rate);
    const itemGst = (itemBasic * gstPct) / 100;
    const itemTotal = itemBasic + itemGst + rfqFreightPerItem;
    return {
      poNo,
      item: `${l.boqRef} · ${l.desc}`.trim(),
      itemQty: l.qty,
      lines: [l],
      vendor: l1,
      vendorGstin: String(vm?.data.gstin ?? '').trim(),
      vendorAddress: String(vm?.data.address ?? '').trim(),
      contact: c.contact,
      phone: c.phone,
      paymentTerms: t.pay ?? '',
      gstPct: t.gst ?? '',
      freight: rfqFreightPerItem > 0 ? String(Math.round(rfqFreightPerItem * 100) / 100) : '',
      deliveryDays: String(deliveryDays),
      deliveryDate,
      deliverySite,
      value: String(Math.round((itemTotal / 100000) * 100) / 100),
      basic: itemBasic,
      gstAmt: Math.round(itemGst * 100) / 100,
      total: Math.round(itemTotal * 100) / 100,
      totalWords: rupeesInWords(itemTotal),
      terms,
      remarks: '',
      issuedBy: '',
      sourceRfq: rfq.ref,
    };
  });
  return {
    l1,
    vendorGstin: String(vm?.data.gstin ?? '').trim(),
    vendorAddress: String(vm?.data.address ?? '').trim(),
    contact: c.contact,
    phone: c.phone,
    paymentTerms: t.pay ?? '',
    gstPct: t.gst ?? '',
    deliveryDays: String(deliveryDays),
    deliveryDate,
    deliverySite,
    terms,
    sourceRfq: rfq.ref,
    total: Math.round(total * 100) / 100,
    totalWords: rupeesInWords(total),
    lines,
    drafts,
  };
}

/**
 * Singular form: the whole RFQ as ONE purchase order — every awarded line
 * on a single order, the RFQ's freight in full, numbers starting from the
 * per-item series. The screens that draft a single PO row from an RFQ
 * (boq-indent desk, comparative, cmp statement) hold and write this.
 * null when buildL1PoDrafts has nothing to build.
 */
export function buildL1PoDraft(args: {
  rfq: RecordRow;
  view: RfqView;
  stats: Map<string, SupplierStats>;
  boqByRef: Map<string, RecordRow>;
  projectSites: string[];
  pos: RecordRow[];
  vendors?: RecordRow[];
  defaultTerms?: string;
}): L1PoDraft | null {
  const build = buildL1PoDrafts(args);
  if (!build || build.drafts.length === 0) return null;
  const basic = build.drafts.reduce((s, d) => s + d.basic, 0);
  const gstAmt = Math.round(build.drafts.reduce((s, d) => s + d.gstAmt, 0) * 100) / 100;
  const freight = build.drafts.reduce((s, d) => s + (Number(d.freight) || 0), 0);
  const qty = build.drafts.reduce((s, d) => s + (Number(d.itemQty) || 0), 0);
  return {
    poNo: build.drafts[0].poNo,
    item: build.drafts.map((d) => d.item).join('; '),
    itemQty: String(qty),
    lines: build.lines,
    vendor: build.l1,
    vendorGstin: build.vendorGstin,
    vendorAddress: build.vendorAddress,
    contact: build.contact,
    phone: build.phone,
    paymentTerms: build.paymentTerms,
    gstPct: build.gstPct,
    freight: freight > 0 ? String(Math.round(freight * 100) / 100) : '',
    deliveryDays: build.deliveryDays,
    deliveryDate: build.deliveryDate,
    deliverySite: build.deliverySite,
    value: String(Math.round((build.total / 100000) * 100) / 100),
    basic,
    gstAmt,
    total: build.total,
    totalWords: build.totalWords,
    terms: build.terms,
    remarks: '',
    issuedBy: '',
    sourceRfq: build.sourceRfq,
  };
}
