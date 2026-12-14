"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ADMIN_PAGE_SIZE, ADMIN_PAGE_SIZES } from "./AdminPager";
import { adminRequest } from "./client";

type Field = { name: string; label: string; placeholder?: string; options?: Record<string, string>; date?: boolean; secondary?: boolean; requiredOption?: boolean };
type ListConfig<K extends string> = { path: string; key: string; fields: Field[]; sorts: readonly K[]; defaults?: Record<string, string> };
type PageData = { total: number; page: number; pageSize: number };
export const createdDateFields: Field[] = [
  { name: "from", label: "创建起日", date: true, secondary: true },
  { name: "to", label: "创建止日", date: true, secondary: true },
];

export function listConfig<const K extends string>(config: ListConfig<K>) { return config; }

function cleanFilters(fields: Field[], params: URLSearchParams) {
  const filters: Record<string, string> = {};
  for (const field of fields) {
    const value = params.get(field.name)?.trim();
    if (!value || (field.options && !Object.hasOwn(field.options, value))) continue;
    if (field.date && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value + "T00:00:00Z").toJSON()?.slice(0, 10) !== value)) continue;
    filters[field.name] = value;
  }
  return filters;
}

export function useAdminList<T, K extends string = string>(config: ListConfig<K>, enabled = true) {
  const [query, setQuery] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ query: string; revision: number; items: T[]; total: number; error: string }>();
  const [dateError, setDateError] = useState("");
  useEffect(() => {
    const read = () => setQuery(new URLSearchParams(window.location.search).toString());
    read();
    window.addEventListener("popstate", read);
    window.addEventListener("pageshow", read);
    return () => {
      window.removeEventListener("popstate", read);
      window.removeEventListener("pageshow", read);
    };
  }, []);

  const params = new URLSearchParams(query ?? "");
  const filters = cleanFilters(config.fields, params);
  for (const [name, value] of Object.entries(config.defaults ?? {})) {
    if (!filters[name]) filters[name] = value;
  }
  const candidate = params.get("sortBy");
  const sortBy = config.sorts.find((key) => key === candidate);
  const sortDir = params.get("sortDir") === "asc" ? "asc" : "desc";
  const requestedPage = Number(params.get("page"));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const pageSize = ADMIN_PAGE_SIZES.find((size) => size === Number(params.get("pageSize"))) ?? ADMIN_PAGE_SIZE;
  const request = new URLSearchParams(filters);
  request.set("page", String(page));
  request.set("pageSize", String(pageSize));
  if (sortBy) {
    request.set("sortBy", sortBy);
    request.set("sortDir", sortDir);
  }
  const requestQuery = request.toString();

  useEffect(() => {
    if (!enabled || query === null) return;
    const controller = new AbortController();
    const currentLocation = window.location.pathname + window.location.search;
    void adminRequest<PageData & Record<string, unknown>>(`${config.path}?${requestQuery}`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted || window.location.pathname + window.location.search !== currentLocation) return;
        const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
        if (page > lastPage) {
          const corrected = new URLSearchParams(query);
          corrected.set("page", String(lastPage));
          window.history.replaceState(null, "", `?${corrected}${window.location.hash}`);
          setQuery(new URLSearchParams(window.location.search).toString());
          return;
        }
        const rows = data[config.key];
        if (!Array.isArray(rows) || !Number.isSafeInteger(data.total) || data.total < 0) {
          throw new Error("服务器返回的列表数据不完整，请重试");
        }
        setResult({ query: requestQuery, revision, items: rows as T[], total: data.total, error: "" });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || window.location.pathname + window.location.search !== currentLocation) return;
        setResult({ query: requestQuery, revision, items: [], total: 0, error: reason instanceof Error ? reason.message : "列表加载失败" });
      });
    return () => controller.abort();
  }, [config, enabled, page, pageSize, query, requestQuery, revision]);

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const search = next.toString();
    window.history.replaceState(null, "", (search ? `?${search}` : window.location.pathname) + window.location.hash);
    setQuery(new URLSearchParams(window.location.search).toString());
  }

  function apply(next: Record<string, string>) {
    if (next.from && next.to && next.from > next.to) {
      setDateError("创建止日不能早于创建起日。");
      return;
    }
    setDateError("");
    update({ ...next, page: "1" });
    setRevision((value) => value + 1);
  }

  const current = query !== null && result?.query === requestQuery && result.revision === revision ? result : undefined;
  return {
    filters, fields: config.fields, sortBy, sortDir, page, pageSize,
    loading: !current, error: current?.error ?? "", dateError, items: current?.items ?? [], total: current?.total ?? 0,
    apply, refresh: () => setRevision((value) => value + 1),
    setPage: (next: number) => update({ page: String(next) }),
    setPageSize: (size: number) => update({ pageSize: String(size), page: "1" }),
    sort: (key: K) => update({ sortBy: key, sortDir: sortBy === key && sortDir === "asc" ? "desc" : "asc", page: "1" }),
    detailHref: (path: string) => `${path}?${requestQuery}`,
  };
}

export function useAdminListBack(path: string) {
  const [search, setSearch] = useState("");
  useEffect(() => { setSearch(window.location.search); }, []);
  return path + search;
}

export function AdminListControls({ list, trailing }: { list: Pick<ReturnType<typeof useAdminList>, "filters" | "fields" | "apply" | "refresh" | "dateError">; trailing?: ReactNode }) {
  const renderField = (field: Field) => {
    const value = list.filters[field.name] ?? "";
    if (field.options) return <label className="admin-field" key={field.name}>{field.label}<select aria-label={field.label} name={field.name} defaultValue={value}>
      {!field.requiredOption && <option value="">全部</option>}{Object.entries(field.options).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>;
    return <label className="admin-field" key={field.name}>{field.label}<input aria-label={field.label} name={field.name} type={field.date ? "date" : "text"} defaultValue={value} placeholder={field.placeholder} /></label>;
  };
  const secondary = list.fields.filter((field) => field.secondary);
  return <form className="admin-list-filters" key={JSON.stringify(list.filters)} onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    list.apply(Object.fromEntries(list.fields.map(({ name }) => [name, String(data.get(name) ?? "").trim()])));
  }}>
    <div className="admin-toolbar">{list.fields.filter((field) => !field.secondary).map(renderField)}</div>
    {secondary.length > 0 && <details open={secondary.some(({ name }) => Boolean(list.filters[name])) || undefined}>
      <summary>更多筛选{secondary.some(({ date }) => date) ? "（创建日期按北京时间，含起止日）" : ""}</summary>
      <div className="admin-toolbar">{secondary.map(renderField)}</div>
    </details>}
    {list.dateError && <p className="admin-alert error" role="alert">{list.dateError}</p>}
    <div className="admin-list-actions">
      <div className="admin-actions">
        <button className="admin-button primary" type="submit">应用筛选</button>
        <button className="admin-button" type="button" onClick={(event) => {
          event.currentTarget.form?.reset();
          list.apply(Object.fromEntries(list.fields.map(({ name }) => [name, ""])));
        }}>重置筛选</button>
        <button className="admin-button" type="button" onClick={list.refresh}>刷新</button>
      </div>
      {trailing}
    </div>
  </form>;
}

export function AdminSortHeader<K extends string>({ field, label, list }: { field: K; label: string; list: { sortBy?: string; sortDir: string; sort: (field: K) => void } }) {
  const direction = list.sortBy === field ? (list.sortDir === "asc" ? "ascending" : "descending") : "none";
  return <th scope="col" aria-sort={direction}><button className="admin-sort-button" type="button" onClick={() => list.sort(field)}>
    {label} <span aria-hidden="true">{direction === "ascending" ? "↑" : direction === "descending" ? "↓" : "↕"}</span>
  </button></th>;
}
