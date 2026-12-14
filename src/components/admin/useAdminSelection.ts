"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

/** Row multi-select for admin tables. Clears when the list query fingerprint changes. */
export function useAdminSelection(pageIds: string[], resetKey: string) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setSelected(new Set());
  }, [resetKey]);

  const pageIdSet = useMemo(() => new Set(pageIds), [pageIds]);

  const selectedOnPage = useMemo(
    () => pageIds.filter((id) => selected.has(id)),
    [pageIds, selected],
  );

  const allPageSelected = pageIds.length > 0 && selectedOnPage.length === pageIds.length;
  const somePageSelected = selectedOnPage.length > 0 && !allPageSelected;

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const togglePage = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (pageIds.every((id) => next.has(id))) {
        for (const id of pageIds) next.delete(id);
      } else {
        for (const id of pageIds) next.add(id);
      }
      return next;
    });
  }, [pageIds]);

  const clear = useCallback(() => setSelected(new Set()), []);

  const selectedIds = useMemo(() => Array.from(selected), [selected]);

  return {
    selected,
    selectedIds,
    selectedCount: selected.size,
    selectedOnPage,
    allPageSelected,
    somePageSelected,
    isSelected: (id: string) => selected.has(id),
    toggle,
    togglePage,
    clear,
    /** Drop ids that are no longer on the current page payload (optional prune). */
    pruneToKnown: () => {
      setSelected((prev) => {
        const next = new Set<string>();
        for (const id of prev) if (pageIdSet.has(id)) next.add(id);
        return next.size === prev.size ? prev : next;
      });
    },
  };
}
