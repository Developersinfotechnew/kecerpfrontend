/**
 * Sub-section index for the top-bar global search.
 *
 * The nav catalogue names only the modules; the *inner* titles — a tab on the
 * BOQ desk, a panel on Task assign — live inside the screens and have no
 * catalogue row. This static index gives the search a second layer: query
 * words match here too, and a hit navigates to the owning screen, optionally
 * with a ?tab= / ?lens= deep link to land on the section itself.
 *
 * Keep entries short and curated. Adding a new sub-section is one row.
 */

export interface SubSection {
  /** Displayed title, e.g. "Assigner dashboard". */
  title: string;
  /** The owning module's label, shown under the title. */
  module: string;
  /** Path; a query string lands on the right tab. */
  path: string;
  /** Extra words the user might type ("assignee", "completion", …). */
  keywords?: string[];
}

export const SUB_SECTIONS: SubSection[] = [
  // ---- Head office · task assign -------------------------------
  {
    title: 'Assigner dashboard',
    module: 'Task assign',
    path: '/head-office/tasks',
    keywords: ['assignee', 'assigner', 'my tasks', 'completion', 'average progress', 'blocked', 'overdue'],
  },
  {
    title: 'Task board',
    module: 'Task assign',
    path: '/head-office/tasks',
    keywords: ['kanban', 'open', 'in progress', 'completed'],
  },

  // ---- EPC · BOQ indent desk tabs ------------------------------
  {
    title: 'BOQ items',
    module: 'BOQ Indent Desk · BOQ',
    path: '/epc/boq-indent?tab=boq',
    keywords: ['estimation', 'rate', 'balance'],
  },
  {
    title: 'Site indents & PRs',
    module: 'BOQ Indent Desk · Indents / PR',
    // Execution-only register: land it in the execution lens, where the tab
    // exists; the commercial lens falls back to the Overview.
    path: '/epc/boq-indent?lens=execution&tab=pr',
    keywords: ['purchase requirement', 'indent', 'raised by', 'priority'],
  },
  {
    title: 'RFQ registers',
    module: 'RFQ Module',
    path: '/epc/rfq',
    keywords: ['vendors invited', 'offers', 'quote', 'rfq registers'],
  },
  {
    title: 'Purchase orders',
    module: 'Raise PO',
    path: '/registers/raise_po',
    keywords: ['purchase order', 'draft', 'issued', 'delivery'],
  },
  {
    title: 'Comparative statement',
    module: 'Comparative statement',
    path: '/epc/comparative',
    keywords: ['technical evaluation', 'commercial comparison', 'cleared', 'awards', 'evaluation criteria'],
  },
  {
    title: 'Print & export',
    module: 'BOQ Indent Desk',
    path: '/epc/boq-indent?tab=pt',
    keywords: ['report', 'export'],
  },
  {
    title: 'Overview',
    module: 'BOQ Indent Desk',
    path: '/epc/boq-indent?tab=ov',
    keywords: ['boq value', 'indented value', 'balance value', 'awaiting'],
  },

  // ---- EPC dashboards ------------------------------------------
  {
    title: 'DCI dashboard',
    module: 'EPC · Document Control',
    path: '/epc/dci-dashboard',
    keywords: ['document control', 'dci', 'submission', 'publication'],
  },
  {
    title: 'Milestones',
    module: 'EPC Dashboard',
    path: '/epc/dashboard',
    keywords: ['l1', 'macro', 'schedule'],
  },
  {
    title: 'Governance',
    module: 'EPTP Dashboard',
    path: '/eptp/dashboard',
    keywords: ['eptp', 'governance view'],
  },

  // ---- Planning --------------------------------------------------
  {
    title: 'Gantt chart',
    module: 'Planning and tasks',
    path: '/epc/planning',
    keywords: ['schedule', 'cpm', 'critical path', 'float'],
  },

  // ---- PMC -------------------------------------------------------
  {
    title: 'Contracts',
    module: 'PMC Dashboard',
    path: '/pmc/dashboard',
    keywords: ['handover', 'contract value'],
  },
  {
    title: 'Handover & commissioning',
    module: 'PMC Dashboard',
    path: '/pmc/handover',
    keywords: ['commissioning', 'punch list', 'closeout'],
  },
  {
    title: 'Financials',
    module: 'PMC Dashboard',
    path: '/pmc/financial',
    keywords: ['earned value', 'budget', 'billing'],
  },

  // ---- EPTP ------------------------------------------------------
  {
    title: 'Compliance & BOQ freeze',
    module: 'EPTP',
    path: '/eptp/boq',
    keywords: ['codes', 'engineering boq', 'freeze'],
  },
];
