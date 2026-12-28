export interface ClientUser {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  moduleAccess: Record<string, 'view' | 'add' | 'edit' | 'full'>;
  projectScopeAll: boolean;
  projectIds: string[];
  clientIds: string[];
}

export interface NavItem {
  path: string;
  label: string;
  icon: string;
  modules: string[];
}

export interface NavGroup {
  group: string;
  items: NavItem[];
}

export interface SuiteCatalogue {
  suite: string;
  groups: NavGroup[];
}

/**
 * Partial on purpose. A suite missing from this map falls back to its raw key,
 * so an unrecognised suite renders its code rather than crashing.
 */
export const SUITE_LABELS: Partial<Record<string, string>> = {
  backoffice: 'General',
  shared: 'Head Office',
  client: 'Client',
  epc: 'EPC',
  pmc: 'PMC',
  eptp: 'EPTP',
  om: 'O&M',
};

// ---------------------------------------------------------------------------
// Record engine
// ---------------------------------------------------------------------------

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'currency'
  | 'percent'
  | 'date'
  | 'select'
  /** Several chosen words in one field (value: string[]). */
  | 'multiSelect'
  | 'status'
  | 'ref'
  | 'boolean'
  | 'file'
  /** Several documents / images: an array of FileValue descriptors. */
  | 'files'
  | 'table';

/**
 * The value of a `file` field, stored on the record.
 *
 * A descriptor, not the bytes. `url` carries a short-lived signed token that
 * authorises exactly one download, so a plain anchor opens the document with
 * no extra request and the upload directory stays off the public route table.
 */
export interface FileValue {
  url: string;
  name: string;
  size: number;
  mimetype: string;
}

export type RefTarget = 'project' | 'user' | 'client';

export interface RecordField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: string[];
  /**
   * Live option source: a register key. When set on a select/status field the
   * form feeds the dropdown from that register's title values instead of
   * static options — e.g. GRN vendor follows the Vendor master.
   */
  optionsFrom?: string;
  /**
   * Scope for optionsFrom. When 'project', the live options load for the
   * record's project (e.g. the DSR task dropdown lists only this
   * project's WBS plan), not every project's rows.
   */
  optionsFromScope?: string;
  /**
   * Auto-reflect: when this select is fed from a register, picking an option
   * copies that row's mapped fields onto the form (target key -> source row
   * key). GRN: selecting the PO reflects its item and quantity.
   */
  optionsFromDetail?: Record<string, string>;
  /**
   * Linked dropdown: narrow this select's live options to the source rows
   * whose `matchField` equals the picked sibling field's (`fromField`) value,
   * read through `sourceKey` (defaults to the sibling's own title value).
   * The DSR sub-task list shows only the WBS tasks under the chosen main
   * task.
   */
  optionsFromFilter?: { fromField: string; matchField: string; sourceKey?: string };
  /**
   * Static row filter for optionsFrom: keep only the source rows whose
   * declared data keys equal these values (compared as strings; a blank
   * value matches a missing/blank field). The DSR main-task picker keeps
   * only top-level WBS rows (blank parentCode = the plan's phases), so the
   * sub-task picker then shows the tasks under the phase picked.
   */
  optionsFromWhere?: Record<string, string>;
  /**
   * The options a status/select field shows on the ADD form when the client
   * wants a single path in (the DSR add form offers only "Submit for
   * approval"). The edit form and the register's chip keep the full
   * `options` set; validation runs against `options`.
   */
  createOptions?: string[];
  refType: RefTarget | '';
  align: 'left' | 'right';
  listColumn: boolean;
  defaultValue: string;
  sortOrder: number;
  /** CR-11: row keys for a table field. Absent for every other type. */
  tableColumns?: string[];
  /**
   * What the table editor calls each row (its card header, the remove button
   * and the add button). Planner-backed task tables default to "Task"; a
   * people table such as the Client KYC proprietor/partner/director list
   * sets its own label. Absent = "Task" for planner tables, "Row" otherwise.
   */
  tableRowLabel?: string;
  /**
   * Cell editors for a table field's rows, one spec per row key. A key
   * without a spec gets a free-text cell. A 'select' cell is fed from the
   * project planner's plan JSON — `parentCell` links a select cell to the
   * sibling cell holding the picked parent, so any depth works automatically.
   */
  tableColumnSpecs?: Array<{
    key: string;
    label?: string;
    type: 'text' | 'select' | 'number' | 'percent' | 'file' | 'files' | 'subtasks';
    optionsFrom?: string;
    optionsFromScope?: string;
    level?: 'root' | 'child' | 'grandchild';
    parentCell?: string;
    min?: number;
    max?: number;
    /** Render the cell as a fixed value (e.g. the L1 rate locked on a PO). */
    readonly?: boolean;
  }>;
}

export interface RecordType {
  id: string;
  key: string;
  label: string;
  description: string;
  suite: string;
  icon: string;
  permissionModule: string;
  refPrefix: string;
  titleField: string;
  fields: RecordField[];
  isSystem: boolean;
}

export interface RecordRow {
  id: string;
  ref: string;
  projectId: string | null;
  data: Record<string, unknown>;
  createdBy: { id: string; email: string; name: string };
  updatedBy: { id: string; email: string; name: string };
  createdAt: string;
  updatedAt: string;
}

/** One hit from the global cross-register search (GET /records/search). */
export interface GlobalSearchHit {
  typeKey: string;
  typeLabel: string;
  ref: string;
  title: string;
}

export interface RecordListPage {
  items: RecordRow[];
  total: number;
  limit: number;
  skip: number;
}

export interface RecordTypeVocabulary {
  fieldTypes: FieldType[];
  refTargets: RefTarget[];
  modules: string[];
  suites: string[];
}
