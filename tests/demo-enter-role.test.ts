import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Boundary mocks: admin auth, session creation, dataset service and Prisma.
// The route must set the view-mode cookie only on a fully successful entry and
// must derive the target user strictly from the dataset's own fields.
const requireAdmin = vi.fn();
const createSession = vi.fn();
const getDemoDataSet = vi.fn();
const findFirst = vi.fn();

vi.mock("@/server/admin/auth", async () => {
  const actual = await vi.importActual<typeof import("@/server/admin/auth")>("@/server/admin/auth");
  return { ...actual, requireAdmin: (...args: Parameters<typeof requireAdmin>) => requireAdmin(...args) };
});

vi.mock("@/server/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/server/auth/session")>("@/server/auth/session");
  return { ...actual, createSession: (...args: Parameters<typeof createSession>) => createSession(...args) };
});

vi.mock("@/server/db", () => ({
  prisma: { user: { findFirst: (...args: Parameters<typeof findFirst>) => findFirst(...args) } },
}));

vi.mock("@/server/admin/demo-datasets", () => ({
  getDemoDataSet: (...args: Parameters<typeof getDemoDataSet>) => getDemoDataSet(...args),
}));

const { POST } = await import("@/app/api/admin/demo-datasets/[id]/enter/route");

interface DatasetShape {
  id: string;
  status: string;
  ownerId: string;
  providerUserId: string;
}

function makeDataset(overrides: Partial<DatasetShape> = {}): DatasetShape {
  const id = overrides.id ?? `ds-${randomUUID()}`;
  return {
    id,
    status: "ACTIVE",
    ownerId: `owner-${randomUUID()}`,
    providerUserId: `sitter-${randomUUID()}`,
    ...overrides,
  };
}

function call(role: string, id = `ds-${randomUUID()}`) {
  const req = new Request(`http://localhost/api/admin/demo-datasets/${id}/enter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role }),
  });
  return POST(req, { params: Promise.resolve({ id }) });
}

function cookieValue(res: Response, name: string): string | null {
  const header = res.headers.get("set-cookie") ?? "";
  const match = header.match(new RegExp(`${name}=([^;]*)`));
  return match ? match[1] : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ id: "admin-1", role: "SUPER", status: "ACTIVE" });
  createSession.mockResolvedValue(undefined);
});

describe("demo dataset enter role", () => {
  it("owner entry creates session and sets view-mode cookie to owner", async () => {
    const dataset = makeDataset();
    getDemoDataSet.mockResolvedValueOnce(dataset);
    findFirst.mockResolvedValueOnce({ id: dataset.ownerId, demoKey: `sample:${dataset.id}:owner` });

    const res = await call("owner", dataset.id);

    expect(res.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith(dataset.ownerId);
    expect(cookieValue(res, "petworld_view_mode")).toBe("owner");
    const body = (await res.json()) as { data: { role: string } };
    expect(body.data.role).toBe("owner");
    // target lookup must be tightly scoped to id + expected demo marker
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: dataset.ownerId, demoKey: `sample:${dataset.id}:owner` },
      select: { id: true, demoKey: true },
    });
  });

  it("sitter entry creates session and sets view-mode cookie to sitter", async () => {
    const dataset = makeDataset();
    getDemoDataSet.mockResolvedValueOnce(dataset);
    findFirst.mockResolvedValueOnce({ id: dataset.providerUserId, demoKey: `sample:${dataset.id}:sitter` });

    const res = await call("sitter", dataset.id);

    expect(res.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith(dataset.providerUserId);
    expect(cookieValue(res, "petworld_view_mode")).toBe("sitter");
  });

  it("rejects an inactive dataset with 409 and sets no cookie/session", async () => {
    const dataset = makeDataset({ status: "RESETTING" });
    getDemoDataSet.mockResolvedValueOnce(dataset);

    const res = await call("sitter", dataset.id);

    expect(res.status).toBe(409);
    expect(cookieValue(res, "petworld_view_mode")).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("refuses a mismatched dataset identity with 409 and no cookie/session", async () => {
    const dataset = makeDataset();
    getDemoDataSet.mockResolvedValueOnce(dataset);
    // marker mismatch: lookup resolves nothing
    findFirst.mockResolvedValueOnce(null);

    const res = await call("sitter", dataset.id);

    expect(res.status).toBe(409);
    expect(cookieValue(res, "petworld_view_mode")).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("when session creation fails, no view-mode cookie is written", async () => {
    const dataset = makeDataset();
    getDemoDataSet.mockResolvedValueOnce(dataset);
    findFirst.mockResolvedValueOnce({ id: dataset.providerUserId, demoKey: `sample:${dataset.id}:sitter` });
    createSession.mockRejectedValueOnce(new Error("session store unavailable"));

    const res = await call("sitter", dataset.id);

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(cookieValue(res, "petworld_view_mode")).toBeNull();
  });

  it("rejects an invalid role with 400 and no cookie/session", async () => {
    const dataset = makeDataset();
    getDemoDataSet.mockResolvedValueOnce(dataset);

    const res = await call("admin", dataset.id);

    expect(res.status).toBe(400);
    expect(cookieValue(res, "petworld_view_mode")).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("rejects non-admin callers with 403 and no cookie/session", async () => {
    const { AdminAuthError } = await import("@/server/admin/auth");
    requireAdmin.mockRejectedValueOnce(new AdminAuthError("FORBIDDEN", "需要管理员权限", 403));

    const res = await call("sitter", `ds-${randomUUID()}`);

    expect(res.status).toBe(403);
    expect(cookieValue(res, "petworld_view_mode")).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
  });
});
