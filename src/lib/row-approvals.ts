'use client';

import { useCallback, useEffect, useState } from 'react';

import { approvals } from '@/lib/services';
import type { RecordApprovalState, RecordApprovalSummary } from '@/lib/services';

/**
 * Row-level approval state for a register's records.
 *
 * The rule the approval screens follow: a record that has been **approved**
 * shows only a Details button — it is a settled fact, and the backend freezes
 * it the same way (an edit or delete on an approved record is a 403 for every
 * user, on every route). While the chain is in flight (pending, not parked
 * back with the raiser) the row also shows Details only — the submit already
 * sent it into approval. Rework words (Rejected, Returned, …) and
 * pre-chain drafts keep their Edit so the raiser can fix and resubmit.
 */
/**
 * The registers whose rows open an approval chain (the backend trigger map's
 * keys). Rows on these registers get a Details button whenever their chain
 * is live or settled; rows on every other register keep their plain Edit.
 */
export const CHAIN_REGISTER_KEYS = new Set([
  'purchase_requirements', 'purchase_orders', 'boq_register', 'ra_bills',
  'hse_permits', 'ncr_register', 'itp_plans', 'performance_tests',
  'schedule_milestones', 'payment_milestones', 'onboarding', 'client_onboarding', 'scope_change',
  'dci_documents', 'drawing_register', 'as_built', 'rfi_register',
  'po_amendments', 'vendor_payments', 'advance_payments', 'raise_po',
  'dsr_entries', 'commissioning_tests', 'goods_receipts', 'handover_acceptance',
  'material_issue', 'dispatch_clearances', 'document_publication', 'variation',
]);

/**
 * Status words that mean "approved" on a record's own data, when no chain
 * instance ever opened (a row edited to its approved status by hand, or a
 * register the chain predates). These also freeze the row, same rule.
 */
export const APPROVED_STATUS_WORDS = new Set(['Approved', 'Client approved', 'Verified']);

/**
 * The in-approval words the approval engine stamps on a row the moment its
 * chain opens (Raise PO reads 'Waiting for approvals', procurement reads
 * 'Under approval', most of the rest read 'Requesting', the test / NCR
 * registers read 'In progress', POs read 'Pending approval'). A row in one
 * of these words is already inside its chain: the submit did the sending, so
 * the register hides its Edit on that row — the record is live with a
 * reviewer, not a draft in hand. Rework words (Rejected, Returned, …) are
 * NOT in this set: those rows keep their Edit so the raiser can fix and
 * resubmit.
 */
export const IN_APPROVAL_STATUS_WORDS = new Set([
  'Waiting for approvals',
  'Under approval',
  'Pending approval',
  'Requesting',
  'In progress',
  // Purchase requirement in its PR chain reads the 'Commercial approval'
  // stage (its in-flight stage, one run below the cleared Mgmt approval).
  'Commercial approval',
  // RA bill and payment milestone in-flight words while their certification
  // chains move.
  'Awaiting certification',
  'Claimed',
]);

export function useRowApprovals(typeKey: string, rows: Array<{ ref: string; data: Record<string, unknown> }>) {
  const refs = rows.map((r) => r.ref);
  const byRef = new Map(rows.map((r) => [r.ref, r.data]));
  const [states, setStates] = useState<Record<string, RecordApprovalSummary>>({});
  // True only when the bulk states call actually succeeded. A failure
  // (403, network) must not read as "no chain" — the Send-for-approval
  // action shows only when we positively know the row has no chain.
  const [statesKnown, setStatesKnown] = useState(false);
  const [detail, setDetail] = useState<RecordApprovalState | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);

  useEffect(() => {
    if (refs.length === 0) {
      setStates({});
      setStatesKnown(false);
      return;
    }
    setStatesKnown(false);
    let cancelled = false;
    approvals
      .recordStates(typeKey, refs)
      .then((s) => {
        if (!cancelled) {
          setStates(s ?? {});
          setStatesKnown(true);
        }
      })
      .catch((err) => {
        // A silent {} here means "show Edit everywhere", which reads as the
        // rule not working. Log the real cause once per screen instead.
        console.warn('[row-approvals] recordStates failed for', typeKey, err);
        if (!cancelled) setStates({});
      });
    return () => {
      cancelled = true;
    };
    // The refs list identity changes on every load; the joined key is the
    // real trigger (same rows = no refetch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeKey, refs.join(',')]);

  /**
   * True when the row is frozen: its latest chain is approved, or the row's
   * own status already reads approved even with no chain ever opened on it.
   */
  const isApproved = (ref: string): boolean => {
    if (states[ref]?.status === 'approved') return true;
    const word = String(byRef.get(ref)?.status ?? '');
    return APPROVED_STATUS_WORDS.has(word);
  };
  /**
   * True when Details applies: the row has a chain, or its status shows the
   * approval outcome (that state is worth looking at, not just editing).
   */
  const hasChain = (ref: string): boolean => {
    if (states[ref] !== undefined) return true;
    return APPROVED_STATUS_WORDS.has(String(byRef.get(ref)?.status ?? ''));
  };

  const openDetail = useCallback(
    async (ref: string) => {
      setDetailBusy(true);
      try {
        const state = await approvals.recordState(typeKey, ref);
        if (state) setDetail(state);
      } finally {
        setDetailBusy(false);
      }
    },
    [typeKey],
  );

  /**
   * True while the row's own chain is in flight: the live state is pending
   * (and not parked back with the requester for rework), or the row's own
   * status / stage word is one the engine stamped when the chain opened.
   * The register hides Edit on such rows — the submit already sent the
   * record into approval; only the rework words keep their Edit.
   */
  const inApproval = (ref: string): boolean => {
    const st = states[ref];
    if (st && st.status === 'pending' && !st.awaitingUser) return true;
    const row = byRef.get(ref);
    const word = String(row?.status ?? row?.stage ?? '');
    return IN_APPROVAL_STATUS_WORDS.has(word);
  };

  return { isApproved, hasChain, inApproval, statesKnown, states, openDetail, detail, setDetail, detailBusy };
}
