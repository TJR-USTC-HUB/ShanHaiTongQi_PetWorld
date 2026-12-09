import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adminListFields, createdAtRange, dateRangeError, isOrderedDateRange, listPagination } from "@/server/admin/list-query";

const schema = z.object(adminListFields).refine(isOrderedDateRange, dateRangeError);

describe("admin list query", () => {
  it("defaults to the first page with 20 items", () => {
    expect(listPagination(schema.parse({}))).toEqual({ page: 1, pageSize: 20, skip: 0 });
  });

  it.each([10, 20, 50, 100])("accepts pageSize=%s in URL parameters", (pageSize) => {
    expect(listPagination(schema.parse({ page: "3", pageSize: String(pageSize) })))
      .toEqual({ page: 3, pageSize, skip: 2 * pageSize });
  });

  it.each(["", "0", "25", "10.5", "1e2", " 20 "])("rejects pageSize=%j", (pageSize) => {
    expect(schema.safeParse({ pageSize }).success).toBe(false);
  });

  it.each([
    { page: "0" }, { page: "1.5" }, { sortDir: "ASC" },
    { from: "2025-02-29" }, { to: "2024-02-30" }, { from: "2024-2-09" },
    { to: "2024-01-01T00:00:00Z" }, { from: "2024-05-02", to: "2024-05-01" },
  ])("rejects invalid query %j", (query) => {
    expect(schema.safeParse(query).success).toBe(false);
  });

  it("includes the full Beijing calendar day across leap-day rollover", () => {
    const query = schema.parse({ from: "2024-02-29", to: "2024-02-29" });
    expect(createdAtRange(query)).toEqual({
      gte: new Date("2024-02-28T16:00:00Z"),
      lt: new Date("2024-02-29T16:00:00Z"),
    });
  });

  it("supports either boundary independently", () => {
    expect(createdAtRange(schema.parse({ from: "2024-12-31" })))
      .toEqual({ gte: new Date("2024-12-30T16:00:00Z") });
    expect(createdAtRange(schema.parse({ to: "2024-12-31" })))
      .toEqual({ lt: new Date("2024-12-31T16:00:00Z") });
    expect(createdAtRange(schema.parse({}))).toBeUndefined();
  });
});
