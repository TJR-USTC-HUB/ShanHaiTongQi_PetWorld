"use client";

import { useEffect, useState } from "react";
import type { KnowledgeCatalogView } from "@/lib/contracts/knowledge-catalog";
import { adminRequest } from "./client";

export function useKnowledgeCards<T>(url: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    url: string;
    revision: number;
    rows: T[];
    catalog: KnowledgeCatalogView | null;
    error: string;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    void adminRequest<{ cards: T[]; catalog: KnowledgeCatalogView }>(url, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          setResult({ url, revision, rows: data.cards ?? [], catalog: data.catalog ?? null, error: "" });
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ url, revision, rows: [], catalog: null, error: reason instanceof Error ? reason.message : "列表加载失败" });
        }
      });
    return () => controller.abort();
  }, [url, revision]);

  const current = result?.url === url && result.revision === revision ? result : undefined;
  return {
    rows: current?.rows ?? [],
    catalog: current?.catalog ?? null,
    error: current?.error ?? "",
    loading: !current,
    refresh: () => setRevision((value) => value + 1),
  };
}