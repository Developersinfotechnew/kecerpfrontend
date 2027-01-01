'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { useSession } from '@/app/session';
import { Button, Bar, Chip, DataTable, Notice, PageHead, Panel, VitalsRail } from '@/components/ui';
import { toast } from '@/components/toast';
import {
  hoTasks,
  projects,
  type HoTask,
  type HoTaskCategory,
  type HoTaskStatus,
  type HoTaskSummary,
  type HoTaskTracker,
  type HoTaskTrackerEmployee,
  type HoTaskTrackerRow,
  type HoTaskUserOption,
  type ProjectOption,
} from '@/lib/services';

/**
 * KEC's head-office departments, shown on the completion tracker even when a
 * department still has no tasks. Free-text on assign, so new names that
 * appear in the data are picked up from the tracker's live list.
 */
const KEC_DEPARTMENTS = [
  'Commercial - Sales',
  'Procurement',
  'Ceoooffice',
  'Business intelligence',
  'Marketing',
  'LMC & Pipeline',
  'General',
];

/**
 * Head Office — Task Assign.
 *
 * Super admin and director assign tasks to employees (`ho-task:create`).
 * The employee updates status, progress and note on their own task
 * (`ho-task:update`, ownership enforced server side); management sees the
 * result on the same board. The list scope is role-based: the management
 * roles get the whole board, everyone else only their own tasks — that is
 * enforced in ho-task.routes.ts, the UI only hides controls.
 */

const STATUS_OPTIONS: { value: HoTaskStatus; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'completed', label: 'Completed' },
];

const CATEGORY_OPTIONS: { value: HoTaskCategory; label: string }[] = [
  { value: 'operations', label: 'Operations' },
  { value: 'documentation', label: 'Documentation' },
  { value: 'reporting', label: 'Reporting' },
  { value: 'procurement', label: 'Procurement' },
  { value: 'site-work', label: 'Site work' },
  { value: 'other', label: 'Other' },
];

const PROGRESS_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'All progress' },
  { value: 'none', label: 'No progress' },
  { value: 'partial', label: '1–99%' },
  { value: 'full', label: 'Completed (100%)' },
];

const STATUS_TONE: Record<HoTaskStatus, 'ok' | 'info' | 'warn' | 'mute'> = {
  open: 'mute',
  in_progress: 'info',
  blocked: 'warn',
  completed: 'ok',
};

const PRIORITY_TONE: Record<HoTask['priority'], 'ok' | 'warn' | 'bad'> = {
  low: 'ok',
  medium: 'warn',
  high: 'bad',
};

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isOverdue(t: HoTask): boolean {
  if (t.status === 'completed' || !t.dueDate) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(t.dueDate);
  return !Number.isNaN(due.getTime()) && due < today;
}

const inputCls = 'w-full rounded px-2.5 py-2 text-[13px]';
const inputStyle = { border: '1px solid var(--line)', background: 'var(--panel)' } as const;

export default function HeadOfficeTasksPage() {
  const { user, can } = useSession();
  const canAssign = can('ho-task:create');
  const canUpdate = can('ho-task:update');

  const [tasks, setTasks] = useState<HoTask[]>([]);
  const [users, setUsers] = useState<HoTaskUserOption[]>([]);
  const [projectOpts, setProjectOpts] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters. Status / category / assignee / text run server side; progress is
  // a client-side bucket over the already-loaded shared list.
  const [statusFilter, setStatusFilter] = useState<HoTaskStatus | ''>('');
  const [categoryFilter, setCategoryFilter] = useState<HoTaskCategory | ''>('');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [mineOnly, setMineOnly] = useState(false);
  const [progressFilter, setProgressFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [empFilter, setEmpFilter] = useState('');

  // Assign form state.
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [linkedRef, setLinkedRef] = useState('');
  const [category, setCategory] = useState<HoTaskCategory>('operations');
  const [department, setDepartment] = useState(KEC_DEPARTMENTS[0]);
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [assignBusy, setAssignBusy] = useState(false);

  // Per-row update panel: the task id currently open in its Update slot.
  const [updating, setUpdating] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<HoTaskStatus>('open');
  const [updateNote, setUpdateNote] = useState('');
  const [updateProgress, setUpdateProgress] = useState(0);
  const [updateAssigneeId, setUpdateAssigneeId] = useState('');
  const [updateBusy, setUpdateBusy] = useState(false);

  // Per-row details panel.
  const [detailsId, setDetailsId] = useState<string | null>(null);

  // Assigner dashboard summary.
  const [summary, setSummary] = useState<HoTaskSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  const loadSummary = useCallback(async () => {
    if (!canAssign) return;
    setSummaryLoading(true);
    try {
      const s = await hoTasks.summary();
      setSummary(s);
    } catch {
      // summary is best-effort; the task list still renders.
    } finally {
      setSummaryLoading(false);
    }
  }, [canAssign]);

  // The completion tracker (by department + by employee) is the admin's
  // roll-up view. It loads with the summary and re-fetches after every
  // assign. On a fetch failure it stays null and the panels fall back to
  // zero-filled cards rather than disappearing.
  const [tracker, setTracker] = useState<HoTaskTracker | null>(null);
  const [trackerLoading, setTrackerLoading] = useState(false);

  const loadTracker = useCallback(async () => {
    if (!canAssign) return;
    setTrackerLoading(true);
    try {
      const t = await hoTasks.tracker();
      setTracker(t);
    } catch {
      // Best-effort: the panels below render zero-filled cards on null.
    } finally {
      setTrackerLoading(false);
    }
  }, [canAssign]);

  useEffect(() => {
    void loadSummary();
    void loadTracker();
  }, [loadSummary, loadTracker]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [list, picker] = await Promise.all([
        hoTasks.list({
          status: statusFilter,
          category: categoryFilter,
          assigneeId: assigneeFilter || undefined,
          search: search || undefined,
          mine: canAssign ? mineOnly : true,
        }),
        canAssign || canUpdate
          ? hoTasks.users()
          : Promise.resolve([] as HoTaskUserOption[]),
      ]);
      setTasks(list);
      setUsers(picker);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load tasks');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, assigneeFilter, search, mineOnly, canAssign, canUpdate]);

  useEffect(() => {
    void load();
  }, [load]);

  // The board is shared live with the KEC CRM: the same rows are written by
  // both apps, so this screen re-polls the list, the assigner summary and the
  // completion tracker every 15s. Silent (no spinner) — only the initial and
  // post-mutation loads set loading.
  useEffect(() => {
    const id = setInterval(() => {
      void load(true);
      void loadSummary();
      void loadTracker();
    }, 15_000);
    return () => clearInterval(id);
  }, [load, loadSummary, loadTracker]);

  // The plant picker needs the project master list; it loads once, and only
  // for users who get the assign panel at all.
  useEffect(() => {
    if (!canAssign) return;
    let alive = true;
    projects
      .list()
      .then((ps) => {
        if (alive) setProjectOpts(ps);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [canAssign]);

  // Ownership is by email: the shared task board is written by both apps,
  // so "my task" / "I assigned it" means my email matches the row's
  // assigneeEmail / assignedByEmail, not a local user id.
  const canEditTask = useCallback(
    (t: HoTask) =>
      canUpdate &&
      !!user?.email &&
      ((t.assignee.email ?? '').toLowerCase() === user.email.toLowerCase() ||
        (t.assignedBy.email ?? '').toLowerCase() === user.email.toLowerCase()),
    [canUpdate, user],
  );

  const counts = useMemo(() => {
    let open = 0;
    let inProgress = 0;
    let blocked = 0;
    let completed = 0;
    let overdue = 0;
    for (const t of tasks) {
      if (t.status === 'open') open += 1;
      else if (t.status === 'in_progress') inProgress += 1;
      else if (t.status === 'blocked') blocked += 1;
      else if (t.status === 'completed') completed += 1;
      if (isOverdue(t)) overdue += 1;
    }
    return { open, inProgress, blocked, completed, overdue };
  }, [tasks]);

  const pct =
    counts.open + counts.inProgress + counts.blocked + counts.completed > 0
      ? Math.round(
          (counts.completed /
            (counts.open + counts.inProgress + counts.blocked + counts.completed)) *
            100,
        )
      : 0;

  const onAssign = async () => {
    if (!title.trim() || !description.trim() || !assigneeId) {
      toast('Task, description and assignee are required', 'warn');
      return;
    }
    setAssignBusy(true);
    try {
      await hoTasks.assign({
        title: title.trim(),
        description: description.trim(),
        assigneeId,
        projectId: projectId || null,
        linkedRef: linkedRef.trim(),
        category,
        department,
        dueDate: dueDate || null,
        priority,
      });
      setTitle('');
      setDescription('');
      setAssigneeId('');
      setProjectId('');
      setLinkedRef('');
      setCategory('operations');
      setDepartment(KEC_DEPARTMENTS[0]);
      setDueDate('');
      setPriority('medium');
      toast('Task assigned', 'ok');
      await load();
      void loadTracker();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not assign the task', 'warn');
    } finally {
      setAssignBusy(false);
    }
  };

  const openUpdate = (t: HoTask) => {
    setUpdating(t.id);
    setUpdateStatus(t.status);
    setUpdateNote(t.updateNote ?? '');
    setUpdateProgress(t.progress ?? 0);
    setUpdateAssigneeId(t.assignee.id);
  };

  const saveUpdate = async (taskId: string) => {
    setUpdateBusy(true);
    try {
      await hoTasks.update(taskId, {
        status: updateStatus,
        updateNote: updateNote,
        progress: updateStatus === 'completed' ? 100 : updateProgress,
        assigneeId: updateAssigneeId || undefined,
      });
      setUpdating(null);
      setUpdateAssigneeId('');
      toast('Task updated', 'ok');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not update the task', 'warn');
    } finally {
      setUpdateBusy(false);
    }
  };

  const submitSearch = () => setSearch(searchInput.trim());

  const assigneesInList = useMemo(
    () =>
      Array.from(new Map(tasks.map((t) => [t.assignee.id, t.assignee])).values()).sort(
        (a, b) => a.name.localeCompare(b.name),
      ),
    [tasks],
  );

  // The department cards: every known KEC department is always shown (an
  // empty one still reads "0 of 0"), plus any new name the data has picked
  // up on a free-text assign.
  const deptRows = useMemo<HoTaskTrackerRow[]>(() => {
    const live = new Map((tracker?.departments ?? []).map((d) => [d.department, d]));
    const names = new Set<string>(KEC_DEPARTMENTS);
    for (const d of live.keys()) names.add(d);
    return Array.from(names).map((name) =>
      live.get(name) ?? {
        department: name,
        total: 0,
        completed: 0,
        pending: 0,
        completionPct: 0,
        avgProgress: 0,
      },
    );
  }, [tracker]);

  // Every active employee gets a row, not just the ones with tasks: the
  // tracker's live rows merged with the roster, zero-filled. When the
  // tracker fetch has not landed, the roster alone still gives each
  // employee a "0 of 0" row.
  const empRows = useMemo(() => {
    // Both the live tracker rows and the roster are keyed by email — the
    // cross-app join key — so a person's tasks written from either app land
    // in the same row.
    const live = new Map<string, HoTaskTrackerEmployee>(
      (tracker?.employees ?? []).map((e) => [e.email, e]),
    );
    for (const u of users) {
      if (!live.has(u.email)) {
        live.set(u.email, {
          email: u.email,
          name: u.name,
          department: 'General',
          total: 0,
          completed: 0,
          pending: 0,
          completionPct: 0,
          avgProgress: 0,
        });
      }
    }
    return Array.from(live.values()).sort(
      (a, b) => b.total - a.total || a.name.localeCompare(b.name),
    );
  }, [tracker, users]);

  // Per-section filters, each a dropdown over its own records. Empty value
  // = unfiltered, so the section always reads back to the full set.
  const filteredDeptRows = useMemo(
    () => (deptFilter ? deptRows.filter((r) => r.department === deptFilter) : deptRows),
    [deptRows, deptFilter],
  );

  const filteredEmpRows = useMemo(
    () => (empFilter ? empRows.filter((r) => r.name.toLowerCase() === empFilter.toLowerCase()) : empRows),
    [empRows, empFilter],
  );

  // The progress filter is a client-side bucket over the loaded shared list —
  // the backend has no progress query param. Completed tasks always read as
  // 100%, so they belong in the "completed" bucket, not "1–99%".
  const visibleTasks = useMemo(() => {
    if (!progressFilter) return tasks;
    if (progressFilter === 'none')
      return tasks.filter((t) => t.status !== 'completed' && !(t.progress ?? 0));
    if (progressFilter === 'partial')
      return tasks.filter((t) => t.status !== 'completed' && (t.progress ?? 0) > 0 && (t.progress ?? 0) < 100);
    return tasks.filter((t) => t.status === 'completed');
  }, [tasks, progressFilter]);

  return (
    <>
      <PageHead
        title="Task assign"
        description="Head office work items. Super admin and director assign a task to an employee; the employee updates status, progress and note; management sees the result on the board."
        actions={
          canAssign ? (
            <>
              <Button
                variant="primary"
                onClick={() => document.getElementById('assign-task-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              >
                Add Task
              </Button>
              <Button onClick={() => setMineOnly(!mineOnly)}>
                {mineOnly ? 'All tasks' : 'My tasks'}
              </Button>
            </>
          ) : null
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <VitalsRail
        items={[
          { label: 'Open', value: String(counts.open) },
          { label: 'In progress', value: String(counts.inProgress) },
          {
            label: 'Blocked',
            value: String(counts.blocked),
            tone: counts.blocked ? 'warn' : undefined,
          },
          {
            label: 'Completed',
            value: String(counts.completed),
            unit: `${pct}%`,
            pct,
            tone: pct >= 60 ? 'ok' : 'warn',
          },
          {
            label: 'Overdue',
            value: String(counts.overdue),
            tone: counts.overdue ? 'bad' : 'ok',
            note: 'due before today',
          },
        ]}
      />

      {canAssign && summary ? (
        <Panel title="Assigner dashboard" sub={`${summary.total} task(s) across your assignments · ${summary.overallPct}% completion`} bodyless>
          <DataTable
            columns={[
              { key: 'name', label: 'Assignee' },
              { key: 'total', label: 'Total', align: 'right' },
              { key: 'completed', label: 'Completed', align: 'right' },
              { key: 'pending', label: 'Pending', align: 'right' },
              { key: 'pct', label: 'Completion' },
              { key: 'progress', label: 'Avg progress' },
            ]}
            rows={summary.rows.map((r) => [
              <span key="n" className="font-medium">{r.name}</span>,
              <span key="t" className="text-right">{r.total}</span>,
              <Chip key="c" tone="ok">{r.completed}</Chip>,
              <span key="p" className="text-right">{r.pending}</span>,
              <div key="pct" className="flex items-center gap-2">
                <Bar pct={r.completionPct} tone={r.completionPct >= 60 ? 'ok' : 'warn'} />
                <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{r.completionPct}%</span>
              </div>,
              <div key="avg" className="flex items-center gap-2">
                <Bar pct={r.avgProgress} tone={r.avgProgress >= 60 ? 'ok' : 'warn'} />
                <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{r.avgProgress}%</span>
              </div>,
            ])}
            empty="No tasks assigned yet."
          />
        </Panel>
      ) : null}

      {canAssign ? (
        <Panel
          title="Completion by department"
          sub={`${(tracker?.overallPct ?? 0)}% overall · ${tracker?.total ?? 0} task(s) tracked`}
          bodyless
          actions={
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="w-[190px] rounded px-2 py-1 text-[12px]"
              style={inputStyle}
            >
              <option value="">All departments</option>
              {Array.from(new Set(deptRows.map((r) => r.department))).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          }
        >
          <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
            {filteredDeptRows.length === 0 ? (
              <div className="col-span-full p-2 text-[13px]" style={{ color: 'var(--muted)' }}>
                No tasks in “{deptFilter}”.
              </div>
            ) : null}
            {filteredDeptRows.map((r) => (
              <div
                key={r.department}
                className="rounded-lg p-3"
                style={{ background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}
              >
                <div className="text-[13px] font-medium">{r.department}</div>
                <div className="mt-1 text-[22px] font-semibold leading-none">
                  {r.completionPct}%
                </div>
                <div className="mt-1 text-[12px]" style={{ color: 'var(--muted)' }}>
                  {r.completed} of {r.total} done
                </div>
                <div className="mt-2">
                  <Bar pct={r.completionPct} tone={r.completionPct >= 60 ? 'ok' : 'warn'} />
                </div>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

      {canAssign ? (
        <Panel
          title="Completion by employee"
          sub={`${empRows.length} employee(s)${tracker ? '' : ' · loading…'}`}
          bodyless
          actions={
            <select
              value={empFilter}
              onChange={(e) => setEmpFilter(e.target.value)}
              className="w-[210px] rounded px-2 py-1 text-[12px]"
              style={inputStyle}
            >
              <option value="">All employees</option>
              {Array.from(new Set(empRows.map((r) => r.name.toLowerCase()))).sort((a, b) =>
                a.localeCompare(b),
              ).map((n) => (
                <option key={n} value={n}>
                  {empRows.find((r) => r.name.toLowerCase() === n)?.name ?? n}
                </option>
              ))}
            </select>
          }
        >
          <DataTable
            columns={[
              { key: 'name', label: 'Employee' },
              { key: 'department', label: 'Department' },
              { key: 'total', label: 'Total', align: 'right' },
              { key: 'completed', label: 'Completed', align: 'right' },
              { key: 'pending', label: 'Pending', align: 'right' },
              { key: 'pct', label: 'Completion' },
              { key: 'avg', label: 'Avg progress' },
            ]}
            rows={filteredEmpRows.map((r) => [
              <span key="n" className="font-medium">{r.name}</span>,
              <span key="d" className="text-[12px]" style={{ color: 'var(--muted)' }}>
                {r.department}
              </span>,
              <span key="t" className="text-right">{r.total}</span>,
              <Chip key="c" tone="ok">{r.completed}</Chip>,
              <span key="p" className="text-right">{r.pending}</span>,
              <div key="pct" className="flex items-center gap-2">
                <Bar pct={r.completionPct} tone={r.completionPct >= 60 ? 'ok' : 'warn'} />
                <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{r.completionPct}%</span>
              </div>,
              <div key="avg" className="flex items-center gap-2">
                <Bar pct={r.avgProgress} tone={r.avgProgress >= 60 ? 'ok' : 'warn'} />
                <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{r.avgProgress}%</span>
              </div>,
            ])}
            empty={empFilter ? `No employees named “${empFilter}”.` : 'No tasks assigned yet.'}
          />
        </Panel>
      ) : null}

      {canAssign ? (
        <div id="assign-task-panel" className="scroll-mt-4">
        <Panel title="Assign a task" sub="Super admin or director only">
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
              Task title
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Short, one-line title"
                maxLength={200}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              />
            </label>
            <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
              Assign to
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              >
                <option value="">Select employee…</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} — {u.role}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
              Category
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as HoTaskCategory)}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              >
                {CATEGORY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
              Department
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              >
                {KEC_DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
              Plant (optional)
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              >
                <option value="">Head office only</option>
                {projectOpts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
              Linked ref (register / drawing / document)
              <input
                value={linkedRef}
                onChange={(e) => setLinkedRef(e.target.value)}
                placeholder="e.g. BOQ-0042, DRG-HV-010"
                maxLength={120}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
                Due date
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className={`${inputCls} mt-1`}
                  style={inputStyle}
                />
              </label>
              <label className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>
                Priority
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as 'low' | 'medium' | 'high')}
                  className={`${inputCls} mt-1`}
                  style={inputStyle}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </label>
            </div>
            <label className="block text-[11.5px] md:col-span-2" style={{ color: 'var(--muted)' }}>
              What is to be done, and to what finish?
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                className={`${inputCls} mt-1`}
                style={inputStyle}
              />
            </label>
            <div className="flex items-end">
              <Button variant="primary" disabled={assignBusy} onClick={() => void onAssign()}>
                {assignBusy ? 'Assigning…' : 'Assign task'}
              </Button>
            </div>
          </div>
        </Panel>
        </div>
      ) : null}

      <Panel
        title={canAssign ? 'Tasks' : 'My tasks'}
        sub={`${visibleTasks.length} shown${loading ? ' · loading…' : ''}`}
        bodyless
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={progressFilter}
              onChange={(e) => setProgressFilter(e.target.value)}
              className="rounded px-2 py-1.5 text-[12.5px]"
              style={inputStyle}
            >
              {PROGRESS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitSearch()}
              placeholder="Search title, note, ref…"
              className="rounded px-2.5 py-1.5 text-[12.5px] w-[190px]"
              style={inputStyle}
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as HoTaskStatus | '')}
              className="rounded px-2 py-1.5 text-[12.5px]"
              style={inputStyle}
            >
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as HoTaskCategory | '')}
              className="rounded px-2 py-1.5 text-[12.5px]"
              style={inputStyle}
            >
              <option value="">All categories</option>
              {CATEGORY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {canAssign ? (
              <select
                value={assigneeFilter}
                onChange={(e) => setAssigneeFilter(e.target.value)}
                className="rounded px-2 py-1.5 text-[12.5px]"
                style={inputStyle}
              >
                <option value="">All employees</option>
                {assigneesInList.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        }
      >
        <DataTable
          columns={[
            { key: 'title', label: 'Task' },
            { key: 'assignee', label: 'Assignee' },
            { key: 'dept', label: 'Department' },
            { key: 'by', label: 'Assigned by' },
            { key: 'category', label: 'Category' },
            { key: 'project', label: 'Plant / ref' },
            { key: 'due', label: 'Due' },
            { key: 'priority', label: 'Priority' },
            { key: 'status', label: 'Status' },
            { key: 'progress', label: 'Progress' },
            { key: 'note', label: 'Latest update' },
            { key: 'updated', label: 'Updated' },
            { key: 'actions', label: '', align: 'right' },
          ]}
          rows={visibleTasks.map((t) => [
            <div key="title" className="pr-4 min-w-[220px]">
              <div className="flex items-center gap-2 font-medium">
                {t.title}
                {isOverdue(t) ? <Chip tone="bad">overdue</Chip> : null}
              </div>
              <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                {t.description}
              </div>
            </div>,
            <div key="assignee" className="pr-3">
              {t.assignee.name}
              <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
                {t.assignee.role}
              </div>
            </div>,
            <span key="dept" className="text-[12px]" style={{ color: 'var(--muted)' }}>
              {t.department || 'General'}
            </span>,
            <span key="by">{t.assignedBy.name}</span>,
            <span key="category" className="text-[12px]" style={{ color: 'var(--muted)' }}>
              {CATEGORY_OPTIONS.find((o) => o.value === t.category)?.label ?? t.category}
            </span>,
            <div key="project" className="pr-3">
              {t.project ? (
                <>{t.project.name}</>
              ) : (
                <span style={{ color: 'var(--faint)' }}>Head office</span>
              )}
              {t.linkedRef ? (
                <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
                  ref: {t.linkedRef}
                </div>
              ) : null}
            </div>,
            <span key="due">{fmtDate(t.dueDate)}</span>,
            <Chip key="priority" tone={PRIORITY_TONE[t.priority]}>
              {t.priority}
            </Chip>,
            <div key="status">
              <Chip tone={STATUS_TONE[t.status]}>
                {STATUS_OPTIONS.find((o) => o.value === t.status)?.label ?? t.status}
              </Chip>
            </div>,
            <div key="progress" className="pr-3 min-w-[90px]">
              <Bar
                pct={t.status === 'completed' ? 100 : t.progress ?? 0}
                tone={
                  t.status === 'blocked' ? 'bad' : t.progress >= 60 ? 'ok' : 'warn'
                }
              />
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--faint)' }}>
                {t.status === 'completed' ? 100 : (t.progress ?? 0)}%
              </div>
            </div>,
            <div key="note" className="max-w-[280px] text-[12px]" style={{ color: 'var(--muted)' }}>
              {t.updateNote ? (
                <>
                  {t.updateNote}
                  {t.updatedAtBy ? (
                    <span style={{ color: 'var(--faint)' }}> — {t.updatedAtBy}</span>
                  ) : null}
                </>
              ) : (
                '—'
              )}
            </div>,
            <span key="updated" className="text-[11.5px]" style={{ color: 'var(--faint)' }}>
              {fmtDateTime(t.updatedAt)}
            </span>,
            <div key="actions" className="flex items-center gap-2">
              {canEditTask(t) ? (
                <Button
                  variant="primary"
                  className="px-[9px] py-1 text-[12px]"
                  onClick={() => (updating === t.id ? setUpdating(null) : openUpdate(t))}
                >
                  {updating === t.id ? 'Cancel' : 'Update'}
                </Button>
              ) : null}
              <Button
                variant="primary"
                className="px-[9px] py-1 text-[12px]"
                onClick={() => (detailsId === t.id ? setDetailsId(null) : setDetailsId(t.id))}
              >
                {detailsId === t.id ? 'Hide' : 'Details'}
              </Button>
            </div>,
          ])}
        />

        {visibleTasks.map((t) =>
          updating === t.id ? (
            <div
              key={t.id}
              className="border-t px-4 py-3"
              style={{ borderColor: 'var(--line-2)', background: 'var(--panel-2)' }}
            >
              <div className="mb-2 text-[12px] font-semibold" style={{ color: 'var(--muted)' }}>
                Update “{t.title}” — {t.assignee.name}
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                  Status
                  <select
                    value={updateStatus}
                    onChange={(e) => setUpdateStatus(e.target.value as HoTaskStatus)}
                    className="mt-1 block rounded px-2 py-1.5 text-[13px]"
                    style={inputStyle}
                  >
                    {STATUS_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                  Progress
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={updateStatus === 'completed' ? 100 : updateProgress}
                    disabled={updateStatus === 'completed'}
                    onChange={(e) => setUpdateProgress(Number(e.target.value))}
                    className="mt-1 block w-[160px]"
                  />
                </label>
                <div className="text-[11.5px] w-[34px] text-right" style={{ color: 'var(--muted)' }}>
                  {updateStatus === 'completed' ? 100 : updateProgress}%
                </div>
                {users.length > 0 ? (
                  <label className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                    Reassign to
                    <select
                      value={updateAssigneeId}
                      onChange={(e) => setUpdateAssigneeId(e.target.value)}
                      className="mt-1 block rounded px-2 py-1.5 text-[13px]"
                      style={inputStyle}
                    >
                      {users
                        .filter((u) => u.id !== t.assignee.id)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} — {u.role}
                          </option>
                        ))}
                    </select>
                  </label>
                ) : null}
                <label className="grow text-[11.5px]" style={{ color: 'var(--muted)' }}>
                  Update note
                  <input
                    value={updateNote}
                    onChange={(e) => setUpdateNote(e.target.value)}
                    placeholder="Where is it now?"
                    className="mt-1 block min-w-[280px] rounded px-2.5 py-1.5 text-[13px]"
                    style={inputStyle}
                  />
                </label>
                <Button variant="primary" disabled={updateBusy} onClick={() => void saveUpdate(t.id)}>
                  {updateBusy ? 'Saving…' : 'Save update'}
                </Button>
              </div>
            </div>
          ) : null,
        )}
      </Panel>

      {detailsId ? (() => {
        const t = tasks.find((x) => x.id === detailsId);
        if (!t) return null;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center"
            style={{ background: 'rgba(0,0,0,0.4)' }}
            onClick={(e) => { if (e.target === e.currentTarget) setDetailsId(null); }}
          >
            <div className="w-full max-w-2xl rounded-lg shadow-xl mx-4" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <div className="flex items-center justify-between px-5 pt-4 pb-2">
                <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>{t.title}</div>
                <button
                  onClick={() => setDetailsId(null)}
                  className="text-[18px] leading-none"
                  style={{ color: 'var(--muted)' }}
                  aria-label="Close details"
                >×</button>
              </div>
              <div className="px-5 pb-5">
                <div className="grid gap-3 md:grid-cols-2 text-[13px]">
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Description</span>
                    {t.description || <span style={{ color: 'var(--faint)' }}>—</span>}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Assignee</span>
                    {t.assignee.name} — {t.assignee.role}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Assigned by</span>
                    {t.assignedBy.name}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Category</span>
                    {CATEGORY_OPTIONS.find((o) => o.value === t.category)?.label ?? t.category}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Department</span>
                    {t.department || 'General'}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Plant</span>
                    {t.project ? t.project.name : <span style={{ color: 'var(--faint)' }}>Head office</span>}
                    {t.linkedRef ? <span className="text-[11px] ml-1" style={{ color: 'var(--faint)' }}>ref: {t.linkedRef}</span> : null}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Due date</span>
                    {fmtDate(t.dueDate)}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Priority</span>
                    <Chip tone={PRIORITY_TONE[t.priority]}>{t.priority}</Chip>
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Status</span>
                    <Chip tone={STATUS_TONE[t.status]}>{STATUS_OPTIONS.find((o) => o.value === t.status)?.label ?? t.status}</Chip>
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Progress</span>
                    {t.status === 'completed' ? 100 : (t.progress ?? 0)}%
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Created</span>
                    {fmtDateTime(t.createdAt)}
                  </div>
                  <div>
                    <span className="block text-[11px] uppercase tracking-wide mb-0.5" style={{ color: 'var(--muted)' }}>Last updated</span>
                    {fmtDateTime(t.updatedAt)}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })() : null}
    </>
  );
}
