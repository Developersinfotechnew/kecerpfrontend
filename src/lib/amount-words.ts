/**
 * 4.3 — "The total is also written in words in lakh and crore, for example
 * Rupees Fourteen Lakh Thirty Four Thousand Only."
 *
 * The PO's total is the landed amount in rupees (basic + GST + freight).
 * Indian grouping runs crore → lakh → thousand → hundred, and the value is
 * an integer in rupees (paise are dropped). "Rupees" prefixes, "Only" caps.
 */

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy',
  'Eighty', 'Ninety',
];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

/** 100..999. */
function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  const s = rest ? `${belowHundred(rest)}` : '';
  return h ? `${ONES[h]} Hundred${s ? ' ' + s : ''}` : belowHundred(rest);
}

/** Split n into Indian groups and walk from the largest down. */
function indianWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;

  if (crore) parts.push(`${indianWords(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

/**
 * Words for a whole-ruppee amount. Pass the total in rupees; the paise are
 * truncated (a PO total is a landed sum, not a bill). Returns
 * "Rupees Fourteen Lakh Thirty Four Thousand Only".
 */
export function rupeesInWords(rupees: number): string {
  const n = Math.round(rupees);
  if (n === 0) return 'Rupees Zero Only';
  return `Rupees ${indianWords(n)} Only`;
}
