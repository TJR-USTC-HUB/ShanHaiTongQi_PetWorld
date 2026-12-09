import { z } from "zod";

const calendarDate = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "请输入有效的 YYYY-MM-DD 日期");

export const adminListFields = {
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100),
    z.enum(["10", "20", "50", "100"]).transform((value) => Number(value) as 10 | 20 | 50 | 100)]).default(20),
  sortDir: z.enum(["asc", "desc"]).optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
};

type DateRange = { from?: string; to?: string };

export function isOrderedDateRange({ from, to }: DateRange) {
  return !from || !to || from <= to;
}

export const dateRangeError = { path: ["to"], message: "结束日期不能早于开始日期" };

export function createdAtRange({ from, to }: DateRange) {
  if (!from && !to) return undefined;
  const gte = from ? new Date(`${from}T00:00:00+08:00`) : undefined;
  const lt = to ? new Date(`${to}T00:00:00+08:00`) : undefined;
  if (lt) lt.setUTCDate(lt.getUTCDate() + 1);
  return { ...(gte && { gte }), ...(lt && { lt }) };
}

export function listPagination({ page = 1, pageSize = 20 }: { page?: number; pageSize?: number }) {
  return { page, pageSize, skip: (page - 1) * pageSize };
}
