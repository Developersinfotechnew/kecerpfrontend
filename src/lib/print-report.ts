'use client';

/**
 * A print-styled report window: the browser's "Save as PDF" is the download.
 *
 * No PDF library in the repo, so the honest path is a print-formatted report
 * opened in its own window. The caller passes live data (critical path rows,
 * the L1 schedule, PO fields), the report renders a KEC-lettered A4 layout,
 * and prints itself on open. "Save as PDF" in the print dialog is the PDF
 * version the client asked for — same bytes, no extra dependency.
 */

export interface ReportTable {
  title: string;
  head: string[];
  rows: string[][];
  /** Per-column alignment, e.g. right-align the numeric tail. */
  aligns?: Array<'left' | 'right'>;
}

export interface ReportSpec {
  title: string;
  /**
   * The document's <title> — the browser's "Save as PDF" default filename.
   * Per-recipient sheets pass one per sheet so a 4-vendor burst saves as
   * four distinct files instead of one name four times.
   */
  fileTitle?: string;
  sub: string;
  meta: string[];
  tables: ReportTable[];
  /** A one-paragraph note under the tables (e.g. PR remarks, or the PO's
   *  numbered terms clauses of 5.1 — line breaks kept, printed verbatim). */
  notes?: string;
  /** Signature blocks across the foot, e.g. ['Prepared by', 'Checked by', 'Approved by']. */
  signatures?: string[];
  /** 4.1: the company GSTIN, entered once under Company and project in the
   *  Print and export tab, printed on every PO's letterhead. */
  companyGstin?: string;
}

/** Opens the report in its own window and writes the document. Returns the
 * window (null when the popup blocker refused), so callers can open a burst
 * of sheets inside one user gesture and then schedule their print dialogs. */
export function openReportWindow(spec: ReportSpec): Window | null {
  const w = window.open('', '_blank', 'width=980,height=700');
  if (!w) return null;

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const tablesHtml = spec.tables
    .map((t) => {
      const align = (i: number): string =>
        t.aligns && t.aligns[i] === 'right' ? 'text-align:right;' : '';
      const head = t.head.map((h, i) => `<th style="${align(i)}">${esc(h)}</th>`).join('');
      const body =
        t.rows.length === 0
          ? `<tr><td colspan="${t.head.length}" style="color:#666">No rows</td></tr>`
          : t.rows
              .map((r) => `<tr>${r.map((c, i) => `<td style="${align(i)}">${esc(c)}</td>`).join('')}</tr>`)
              .join('');
      return `
      <h2>${esc(t.title)}</h2>
      <table>
        <thead><tr>${head}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    `;
    })
    .join('');

  // A totals / notes paragraph and a signature strip, both optional.
  // pre-line: the PO's notes carry the numbered terms clauses of 5.1;
  // without it HTML collapses the line breaks into one wrapped line.
  const notesHtml = spec.notes
    ? `<p style="font-size:11px;margin:14px 0 0;white-space:pre-line">${esc(spec.notes)}</p>`
    : '';
  const sigHtml = spec.signatures && spec.signatures.length
    ? `<div style="display:flex;gap:24px;margin-top:44px;font-size:11px">
         ${spec.signatures.map((s) =>
           `<div style="flex:1;border-top:1px solid #444;padding-top:4px;text-align:center">${esc(s)}</div>`).join('')}
       </div>`
    : '';

  // The <title> is the "Save as PDF" default filename: per-recipient sheets
  // pass their own so a multi-vendor burst saves one file per vendor.
  const fileTitle = spec.fileTitle ?? spec.title;
  w.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(fileTitle)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; padding: 18px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start;
            border-bottom: 3px solid #14462f; padding-bottom: 10px; margin-bottom: 14px; }
    .brand { font-size: 15px; font-weight: 700; color: #14462f; }
    .brand small { display: block; font-weight: 400; font-size: 11px; color: #555; margin-top: 2px; }
    .title { font-size: 18px; font-weight: 700; margin: 2px 0 0; }
    .sub { font-size: 12px; color: #555; margin-top: 3px; }
    .meta { font-size: 11.5px; color: #333; margin: 0 0 14px; }
    .meta span { display: inline-block; margin-right: 18px; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .4px;
         color: #14462f; margin: 16px 0 6px; border-bottom: 1px solid #ccc; padding-bottom: 3px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th { text-align: left; background: #eef3f0; border: 1px solid #ccd6d0;
         padding: 4px 6px; font-size: 10.5px; text-transform: uppercase; letter-spacing: .3px; }
    td { border: 1px solid #dde5e0; padding: 4px 6px; vertical-align: top; }
    tr:nth-child(even) td { background: #f8faf9; }
    .foot { margin-top: 18px; font-size: 10px; color: #888; }
    .noprint { position: fixed; top: 10px; right: 10px; z-index: 9; }
    .noprint button { font: 13px/1.4 Arial; padding: 8px 14px; border: 1px solid #14462f;
                      background: #14462f; color: #fff; border-radius: 4px; cursor: pointer; }
    @media print { .noprint { display: none; } }
  </style>
</head>
<body>
  <div class="noprint"><button onclick="window.print()">Print / Save as PDF</button></div>
  <div class="head">
    <div class="brand">KEC Agritech Pvt. Ltd.<small>Engineering · Procurement · Construction</small>${
      spec.companyGstin ? `<small>GSTIN: ${esc(spec.companyGstin)}</small>` : ''
    }</div>
    <div style="text-align:right">
      <div class="title">${esc(spec.title)}</div>
      <div class="sub">${esc(spec.sub)}</div>
    </div>
  </div>
  <p class="meta">${spec.meta.map((m) => `<span>${esc(m)}</span>`).join('')}</p>
  ${tablesHtml}
  ${notesHtml}
  ${sigHtml}
  <div class="foot">Generated ${new Date().toLocaleString('en-IN')} · KEC Agritech ERP · ${esc(spec.title)}</div>
</body>
</html>`);

  w.document.close();
  return w;
}

/** Opens the report and triggers the print dialog once the document is
 * painted (the single-sheet screens' original behaviour). */
export function openPrintReport(spec: ReportSpec): void {
  const w = openReportWindow(spec);
  if (!w) return;
  // Print once the document is painted, so the user lands on a populated
  // page in the print dialog.
  w.focus();
  setTimeout(() => {
    try {
      w.print();
    } catch {
      // The user can still hit the Print button; the report is complete.
    }
  }, 350);
}

/**
 * Multi-recipient batch in ONE window: one `window.open` (inside the
 * caller's user gesture — a burst of N opens is what popup blockers kill,
 * and even a 2nd single open from a timeout is). The window pages through
 * the sheets with its own bar: "Print / Save as PDF" saves the current
 * sheet under that sheet's `fileTitle`, "Next" flips to the next
 * recipient. N vendors → N distinct PDF files, no window after the first
 * can be blocked, no auto-print to fight.
 */
export function openPrintReportBatch(specs: ReportSpec[]): Window | null {
  if (specs.length === 0) return null;
  const w = window.open('', '_blank', 'width=980,height=700');
  if (!w) return null;

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // The in-page script rebuilds each sheet from this data; a `<` inside a
  // JSON string would close the script tag, so escape it as \u003c.
  const pages = JSON.stringify(
    specs.map((s) => ({
      title: s.title,
      fileTitle: s.fileTitle ?? s.title,
      sub: s.sub,
      meta: s.meta,
      tables: s.tables,
      notes: s.notes ?? '',
      signatures: s.signatures ?? [],
      companyGstin: s.companyGstin ?? '',
    })),
  ).replace(/</g, '\\u003c');

  w.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(specs[0].fileTitle ?? specs[0].title)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; padding: 18px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start;
            border-bottom: 3px solid #14462f; padding-bottom: 10px; margin-bottom: 14px; }
    .brand { font-size: 15px; font-weight: 700; color: #14462f; }
    .brand small { display: block; font-weight: 400; font-size: 11px; color: #555; margin-top: 2px; }
    .title { font-size: 18px; font-weight: 700; margin: 2px 0 0; }
    .sub { font-size: 12px; color: #555; margin-top: 3px; }
    .meta { font-size: 11.5px; color: #333; margin: 0 0 14px; }
    .meta span { display: inline-block; margin-right: 18px; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .4px;
         color: #14462f; margin: 16px 0 6px; border-bottom: 1px solid #ccc; padding-bottom: 3px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th { text-align: left; background: #eef3f0; border: 1px solid #ccd6d0;
         padding: 4px 6px; font-size: 10.5px; text-transform: uppercase; letter-spacing: .3px; }
    td { border: 1px solid #dde5e0; padding: 4px 6px; vertical-align: top; }
    tr:nth-child(even) td { background: #f8faf9; }
    .foot { margin-top: 18px; font-size: 10px; color: #888; }
    .batchbar { position: fixed; top: 10px; right: 10px; z-index: 9; display: flex;
                gap: 8px; align-items: center; background: #fff; padding: 6px 10px;
                border: 1px solid #ccd6d0; border-radius: 6px; box-shadow: 0 2px 6px rgba(0,0,0,.08); }
    .batchbar .stat { font: 11px/1.3 Arial; color: #555; max-width: 360px; }
    .batchbar .stat.done { color: #14462f; font-weight: 700; }
    .batchbar button { font: 13px/1.4 Arial; padding: 8px 14px; border: 1px solid #14462f;
                       background: #14462f; color: #fff; border-radius: 4px; cursor: pointer; }
    .batchbar button.ghost { background: #fff; color: #14462f; }
    @media print { .batchbar { display: none; } }
  </style>
</head>
<body>
  <div class="batchbar">
    <span class="stat" id="bstat"></span>
    <button onclick="bprint()">Print / Save as PDF</button>
    <button class="ghost" onclick="bnext()" id="bnext">Next vendor &#8594;</button>
    <span class="stat done" id="bdone" style="display:none"></span>
  </div>
  <div id="bpage"></div>
  <script>
    var PAGES = ${pages};
    var idx = 0;
    function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    function tableHtml(t) {
      var align = function (i) { return (t.aligns && t.aligns[i] === 'right') ? 'text-align:right;' : ''; };
      var head = t.head.map(function (h, i) { return '<th style="' + align(i) + '">' + esc(h) + '</th>'; }).join('');
      var body = t.rows.length === 0
        ? '<tr><td colspan="' + t.head.length + '" style="color:#666">No rows</td></tr>'
        : t.rows.map(function (r) {
            return '<tr>' + r.map(function (c, i) { return '<td style="' + align(i) + '">' + esc(c) + '</td>'; }).join('') + '</tr>';
          }).join('');
      return '<h2>' + esc(t.title) + '</h2><table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
    }
    function pageHtml(p) {
      var gst = p.companyGstin ? '<small>GSTIN: ' + esc(p.companyGstin) + '</small>' : '';
      var notes = p.notes ? '<p style="font-size:11px;margin:14px 0 0;white-space:pre-line">' + esc(p.notes) + '</p>' : '';
      var sig = p.signatures.length
        ? '<div style="display:flex;gap:24px;margin-top:44px;font-size:11px">'
          + p.signatures.map(function (s) {
              return '<div style="flex:1;border-top:1px solid #444;padding-top:4px;text-align:center">' + esc(s) + '</div>';
            }).join('') + '</div>'
        : '';
      return '<div class="head">'
        + '<div class="brand">KEC Agritech Pvt. Ltd.<small>Engineering · Procurement · Construction</small>' + gst + '</div>'
        + '<div style="text-align:right"><div class="title">' + esc(p.title) + '</div>'
        + '<div class="sub">' + esc(p.sub) + '</div></div></div>'
        + '<p class="meta">' + p.meta.map(function (m) { return '<span>' + esc(m) + '</span>'; }).join('') + '</p>'
        + p.tables.map(tableHtml).join('')
        + notes + sig
        + '<div class="foot">Generated ' + new Date().toLocaleString('en-IN') + ' · KEC Agritech ERP · ' + esc(p.title) + '</div>';
    }
    function render() {
      var p = PAGES[idx];
      // document.title is the "Save as PDF" default name, so it tracks the
      // current vendor on every flip.
      document.title = p.fileTitle;
      document.getElementById('bpage').innerHTML = pageHtml(p);
      document.getElementById('bstat').textContent = 'Vendor ' + (idx + 1) + ' of ' + PAGES.length + ' — ' + p.fileTitle;
      var last = idx + 1 === PAGES.length;
      document.getElementById('bnext').style.display = last ? 'none' : '';
      var done = document.getElementById('bdone');
      done.style.display = last ? '' : 'none';
      done.textContent = last ? (PAGES.length > 1 ? 'All ' + PAGES.length + ' sheets done — close when saved' : 'Close this tab when saved') : '';
    }
    function bprint() { window.print(); }
    function bnext() { if (idx + 1 < PAGES.length) { idx++; render(); } }
    render();
  </script>
</body>
</html>`);
  w.document.close();
  return w;
}
