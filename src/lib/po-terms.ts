/**
 * Spec 5 — Terms and conditions on a purchase order.
 *
 *   5.1  Terms are ours, printed on the order as numbered clauses. Each PO
 *        keeps its own copy.
 *   5.2  A new draft starts from the nine standard terms; the purchase head
 *        or legal reviews the wording before use. Liquidated damages are
 *        0.5% per week, capped at 5% of the order value.
 *   5.3  On the terms list: edit any clause's wording, add a clause by hand
 *        or from the clause list, move a clause up/down, remove it — the
 *        numbers renumber themselves. "Save as default terms" makes the
 *        present list the starting list for all new POs; issued orders are
 *        untouched.
 *
 * Storage: the PO's `terms` field is a plain multi-line string, one clause
 * per line, unnumbered. Numbers are derived at display time so a move or
 * delete never has to fix them by hand (5.3d).
 */

/** The nine standard starting terms (5.2). One clause per line. */
export const STANDARD_PO_TERMS: string[] = [
  'Firm rates: the quoted rates are firm for the quotation validity period and are not subject to escalation.',
  'Conformity to specification: material shall conform to the agreed specification, drawings and standards; non-conforming items will be rejected at the vendor cost.',
  'Delivery and liquidated damages: delivery within the period stated in the order. For delay, liquidated damages at 0.5% of the delayed item value per week, up to a maximum of 5%, without prejudice to the other remedies available.',
  'Test certificates: material shall be accompanied by the applicable test certificates and reports from the manufacturer or an approved body.',
  'Quantity verification: quantity is verified at receipt; shortages or excesses beyond the agreed tolerance are adjusted against the invoice.',
  'GST invoice: the invoice shall show the GST breakup with CGST, SGST/IGST as applicable and the tax invoice number.',
  'Warranty: warranty for twelve months from commissioning, or 1000 running hours, whichever is earlier, or as specified in the order.',
  'Cancellation: the buyer may cancel or reduce the order in whole or in part; the vendor is paid for work actually executed and approved, up to the value of material ordered.',
  'Jurisdiction: the order is governed by the law of, and subject to the jurisdiction of the courts at, the delivery site.',
];

/** The standard terms block as the PO's starting `terms` string. */
export function standardPoTermsText(): string {
  return STANDARD_PO_TERMS.join('\n');
}

/**
 * The clause list a new clause can be pulled from (5.3c). Each entry is
 * insertable text; it lands as an editable clause the operator refines
 * before use.
 */
export const PO_TERMS_LIBRARY: Array<{ label: string; text: string }> = [
  {
    label: 'Packing and transport',
    text: 'Packing shall be suitable for road/rail transport and protect the material against moisture, damage and pilferage; all packing shall be clearly marked and, where required, reclaimed by the vendor.',
  },
  {
    label: 'Unloading',
    text: 'Unloading of material at the site shall be done by the vendor at the vendor cost up to the delivery point stated in the order.',
  },
  {
    label: 'Inspection',
    text: 'The buyer may inspect the material at the vendor works and/or at delivery, and may withhold acceptance until the inspection is completed and reported.',
  },
  {
    label: 'Replacement of rejected material',
    text: 'Material rejected at receipt or inspection shall be replaced by the vendor at its own cost within thirty days of the rejection notice.',
  },
  {
    label: 'Statutory compliance',
    text: 'The vendor shall comply with all applicable statutory, tax and regulatory requirements, including GST, labour and safety, and shall bear the cost of any penalty arising from a vendor default.',
  },
  {
    label: 'Force majeure',
    text: 'Neither party is liable for delay or failure caused by an event beyond its reasonable control, provided the affected party gives notice within seven days and takes all reasonable steps to mitigate.',
  },
  {
    label: 'Arbitration',
    text: 'Any dispute shall first be resolved by negotiation; failing agreement within thirty days, it shall be referred to arbitration under the Arbitration and Conciliation Act, 1996, at a seat to be agreed.',
  },
  {
    label: 'Order acknowledgement',
    text: 'The order becomes binding on receipt of the vendor written acknowledgement within three working days; unacknowledged items are open to cancellation.',
  },
  {
    label: 'Price basis',
    text: 'Rates are on a delivered-at-site basis inclusive of all duties and taxes unless the order states otherwise; the price basis of each item is as quoted.',
  },
];

/**
 * Serialize a clause list into the PO's numbered `terms` string. Numbers
 * renumber automatically from the list order (5.3d).
 */
export function termsFromClauses(clauses: string[]): string {
  return clauses
    .map((c, i) => `${i + 1}. ${c.trim()}`.replace(/\s+/g, ' ').trim())
    .join('\n');
}

/**
 * Parse a `terms` string into clauses. Accepts the numbered form the PO
 * stores ("1. text") and a plain one-clause-per-line form.
 */
export function clausesFromTerms(text: string): string[] {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*\d+[.)]\s*/, '').trim())
    .filter((l) => l.length > 0);
}
