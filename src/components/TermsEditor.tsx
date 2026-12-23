'use client';

import { useState, type CSSProperties } from 'react';

import { PO_TERMS_LIBRARY, clausesFromTerms, termsFromClauses } from '@/lib/po-terms';
import { Button } from '@/components/ui';

/**
 * Spec 5 — the terms editor on a PO draft.
 *
 *   5.3(a) edit any clause's wording
 *   5.3(b) add a clause typed by hand
 *   5.3(c) add a clause from the clause list, then edit it
 *   5.3(d) move a clause up/down or remove it; the numbers fix themselves
 *   5.3(e) "Save these as default terms" — the present list becomes the
 *          starting list for all new POs; orders already made are untouched
 *
 * The PO's `terms` field is the numbered clause list (one per line); this
 * editor keeps it that way on every change.
 */
export function TermsEditor({
  value,
  onChange,
  onSaveDefault,
  savingDefault,
}: {
  value: string;
  onChange: (terms: string) => void;
  onSaveDefault?: (terms: string) => void | Promise<void>;
  savingDefault?: boolean;
}) {
  const clauses = clausesFromTerms(value);
  const [newClause, setNewClause] = useState('');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  function setClause(i: number, text: string): void {
    const next = clauses.slice();
    next[i] = text;
    onChange(termsFromClauses(next));
  }

  function move(i: number, dir: -1 | 1): void {
    const j = i + dir;
    if (j < 0 || j >= clauses.length) return;
    const next = clauses.slice();
    const tmp = next[i];
    next[i] = next[j];
    next[j] = tmp;
    onChange(termsFromClauses(next));
  }

  function remove(i: number): void {
    const next = clauses.slice();
    next.splice(i, 1);
    onChange(termsFromClauses(next));
  }

  function add(text: string): void {
    const t = text.trim();
    if (!t) return;
    onChange(termsFromClauses([...clauses, t]));
    setNewClause('');
  }

  function addFromLibrary(label: string): void {
    const hit = PO_TERMS_LIBRARY.find((l) => l.label === label);
    if (hit) add(hit.text);
  }

  async function saveDefault(): Promise<void> {
    if (!onSaveDefault || savingDefault) return;
    await onSaveDefault(termsFromClauses(clauses));
    setSaveMsg('Default terms updated — every new PO starts from this list.');
    setTimeout(() => setSaveMsg(null), 6000);
  }

  const inputCls = 'w-full rounded px-2.5 py-1.5 text-[13px] outline-none';
  const inputStyle: CSSProperties = { border: '1px solid var(--line)', background: '#fff' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {clauses.map((c, i) => (
        <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span className="shrink-0 w-7 text-right text-[12.5px] font-semibold" style={{ color: 'var(--muted)' }}>
            {i + 1}.
          </span>
          <input
            className={inputCls}
            style={inputStyle}
            value={c}
            onChange={(e) => setClause(i, e.target.value)}
            title="Edit the wording of this clause"
          />
          <button
            type="button"
            className="shrink-0 rounded px-1.5 text-[11px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel-2)' }}
            disabled={i === 0}
            onClick={() => move(i, -1)}
            title="Move up"
          >
            ↑
          </button>
          <button
            type="button"
            className="shrink-0 rounded px-1.5 text-[11px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel-2)' }}
            disabled={i === clauses.length - 1}
            onClick={() => move(i, 1)}
            title="Move down"
          >
            ↓
          </button>
          <button
            type="button"
            className="shrink-0 rounded px-1.5 text-[11px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--red)' }}
            onClick={() => remove(i)}
            title="Remove this clause"
          >
            ✕
          </button>
        </div>
      ))}

      {/* 5.3(b) add by hand + 5.3(c) pull one from the clause list. */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          className={inputCls}
          style={{ ...inputStyle, flex: 1 }}
          placeholder="Type a new clause…"
          value={newClause}
          onChange={(e) => setNewClause(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add(newClause);
            }
          }}
        />
        <Button variant="small" onClick={() => add(newClause)}>Add clause</Button>
        <select
          className={inputCls}
          style={{ ...inputStyle, width: 190 }}
          value=""
          onChange={(e) => {
            if (e.target.value) addFromLibrary(e.target.value);
          }}
          title="Add a clause from the clause list (packing, inspection, arbitration…)"
        >
          <option value="">+ From clause list…</option>
          {PO_TERMS_LIBRARY.map((l) => (
            <option key={l.label} value={l.label}>{l.label}</option>
          ))}
        </select>
      </div>

      {/* 5.3(e) */}
      {onSaveDefault ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Button variant="small" disabled={savingDefault} onClick={() => void saveDefault()}>
            {savingDefault ? 'Saving…' : 'Save these as default terms'}
          </Button>
          {saveMsg ? <span className="text-[12px]" style={{ color: 'var(--green, #1a7f37)' }}>{saveMsg}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
