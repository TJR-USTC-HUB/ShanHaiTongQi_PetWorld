"use client";

import { useEffect, useState } from "react";
import { adminRequest } from "./client";

export function useAdminCollection<T>(url: string, key: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ url: string; revision: number; rows: T[]; error: string }>();

  useEffect(() => {
    const controller = new AbortController();
    void adminRequest<Record<string, T[]>>(url, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ url, revision, rows: data[key], error: "" });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setResult({ url, revision, rows: [], error: reason instanceof Error ? reason.message : "列表加载失败" });
      });
    return () => controller.abort();
  }, [url, key, revision]);

  const current = result?.url === url ? result : undefined;
  return {
    rows: current?.rows ?? [],
    error: current?.error ?? "",
    loading: current?.revision !== revision,
    refresh: () => setRevision((value) => value + 1),
  };
}
