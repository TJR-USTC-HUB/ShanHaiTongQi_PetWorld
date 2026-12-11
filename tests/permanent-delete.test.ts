import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, stat, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// fault 注入开关：必须 hoist 到 vi.mock 工厂可见处；仅用于 case6 让 unlink 失败一次。
const fault = vi.hoisted(() => ({ unlinkEacces: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (fault.unlinkEacces > 0) {
        fault.unlinkEacces -= 1;
        const err = Object.assign(new Error("EACCES"));
        (err as NodeJS.ErrnoException).code = "EACCES";
        throw err;
      }
      return actual.unlink(...args);
    },
  };
});
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { previewDelete, executeDelete, restoreDelete, type SuperActor } from "@/server/admin/data-manager";
import { previewPermanentDelete, purgeDeletedRecord, __testing } from "@/server/admin/permanent-delete";

/**
 * 真实 PostgreSQL + 真实临时文件目录的定向集成测试。
 * 每个 case 自建 fixture（用户/宠物/SUPER 管理员 + 真实 EXECUTED 软删除任务），
 * 只清理本文件记录的 id / storageKey，绝不触碰真实 private 目录。
 */

const scope = `perm-${randomUUID()}`;
const prevStorage = process.env.STORAGE_LOCAL_DIR;
let tmpRoot = "";

const created = {
  userIds: [] as string[],
  petIds: [] as string[],
  mediaIds: [] as string[],
  mediaKeys: [] as string[],
  adminIds: [] as string[],
  jobIds: [] as string[],
};

const actorIds = { super: "", support: "" };
const superActor = () => ({ id: actorIds.super, role: "SUPER" }) as SuperActor;

const idk = () => `${scope}-k-${randomUUID()}`;

beforeAll(async () => {
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), "perm-delete-"));
  process.env.STORAGE_LOCAL_DIR = tmpRoot;
  const mk = async (username: string, role: "SUPER" | "SUPPORT") => {
    const a = await prisma.adminAccount.create({
      data: { username, passwordHash: `x-${randomUUID()}`, displayName: username, role, status: "ACTIVE" },
    });
    created.adminIds.push(a.id);
    return a.id;
  };
  actorIds.super = await mk(`${scope}-super`, "SUPER");
  actorIds.support = await mk(`${scope}-support`, "SUPPORT");
});

async function makeUser(label: string) {
  const u = await prisma.user.create({ data: { displayName: `${scope}-${label}`, demoKey: `${scope}-${label}-${randomUUID()}` } });
  created.userIds.push(u.id);
  return u.id;
}

async function makePet(ownerId: string, label: string) {
  const p = await prisma.pet.create({
    data: { ownerId, slug: `${scope}-pet-${label}-${randomUUID()}`, name: `${scope}-${label}`, species: "猫", profile: {}, publicPrefs: {} },
  });
  created.petIds.push(p.id);
  return p.id;
}

async function makeMedia(ownerId: string, storageKey?: string) {
  const k = storageKey ?? `${scope}-media-${randomUUID()}`;
  const m = await prisma.media.create({ data: { ownerId, storageKey: k, mimeType: "image/png", sizeBytes: 64 } });
  created.mediaIds.push(m.id);
  if (!created.mediaKeys.includes(k)) created.mediaKeys.push(k);
  return { id: m.id, key: k };
}

/** 在临时 private 根下写入真实私有字节文件。 */
async function writePrivateFile(storageKey: string, body = `${scope}-bytes-${randomUUID()}`) {
  const abs = path.join(tmpRoot, ...storageKey.split("/"));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, body);
  return { abs, body, sha256: createHash("sha256").update(body).digest("hex") };
}

/** 真实调用 previewDelete + executeDelete 生成 EXECUTED 软删除任务（不使用伪实现）。 */
async function softDelete(resource: Parameters<typeof previewDelete>[1], targetId: string) {
  const reason = `${scope}-softdel-${resource}`;
  const preview = await previewDelete(superActor(), resource, targetId, { reason, idempotencyKey: idk() });
  const exec = await executeDelete(superActor(), resource, targetId, {
    previewId: preview.previewId,
    expectedRevision: "expectedRevision" in preview ? preview.expectedRevision : 0,
    reason,
    idempotencyKey: idk(),
  });
  const job = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: exec.jobId } });
  if (job.status !== "EXECUTED") throw new Error(`soft delete job not EXECUTED: ${job.status}`);
  created.jobIds.push(exec.jobId);
  return exec.jobId;
}

async function statNoThrow(abs: string) {
  return stat(abs).then(() => "exists" as const, (e: NodeJS.ErrnoException) => e.code ?? "ERR");
}

describe("permanent-delete 定向真实集成", () => {
  it("1. generic 宠物软删除后业务表消失且可 restore，另一个宠物留存", async () => {
    const owner = await makeUser("p1");
    const petA = await makePet(owner, "a");
    const petB = await makePet(owner, "b");
    const jobId = await softDelete("pets", petA);
    expect(await prisma.pet.findUnique({ where: { id: petA } })).toBeNull();
    expect(await prisma.pet.findUnique({ where: { id: petB } })).not.toBeNull();
    const restored = await restoreDelete(superActor(), "pets", petA, { jobId, reason: `${scope}-restore`, idempotencyKey: idk() });
    expect(restored.restored).toBe(true);
    expect(await prisma.pet.findUnique({ where: { id: petA } })).not.toBeNull();
    expect(await prisma.pet.findUnique({ where: { id: petB } })).not.toBeNull();
  });

  it("2. 新独立 pet 软删除后 purge：backup/input 清空、status PURGED、restore 失败、getDetail 404、同 key 重放同 result、换 reason 同 key 409", async () => {
    const owner = await makeUser("p2");
    const petId = await makePet(owner, "purge");
    const jobId = await softDelete("pets", petId);

    const preview = await previewPermanentDelete(superActor(), "pets", petId, { jobId });
    expect(preview.canPurge).toBe(true);
    expect(preview.filesToDelete).toBe(0);

    const reason = `${scope}-purge`;
    const key = idk();
    const result = await purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: petId, reason, idempotencyKey: key });
    expect(result.purged).toBe(true);

    const job = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe("PURGED");
    expect(job.backup).toBeNull();
    const bound = job.input as Record<string, unknown>;
    expect(bound.purgeJobId).toBeTruthy();
    expect(bound.graph).toBeUndefined();

    await expect(
      restoreDelete(superActor(), "pets", petId, { jobId, reason: `${scope}-restore-after`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 404 });
    expect(await prisma.pet.findUnique({ where: { id: petId } })).toBeNull();

    // 同 key 同 payload 重放原 result
    const replay = await purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: petId, reason, idempotencyKey: key });
    expect(replay).toEqual(result);

    // 换 reason 同 key -> 409
    await expect(
      purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: petId, reason: `${scope}-other-reason`, idempotencyKey: key }),
    ).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("3. media 私有字节文件 purge 后 stat ENOENT，owner/其他宠不变", async () => {
    const owner = await makeUser("p3");
    const petId = await makePet(owner, "media-pet");
    const media = await makeMedia(owner);
    const other = await makeMedia(owner);
    await prisma.media.update({ where: { id: media.id }, data: { petId } });
    await writePrivateFile(media.key);
    await writePrivateFile(other.key);

    const jobId = await softDelete("media", media.id);
    const preview = await previewPermanentDelete(superActor(), "media", media.id, { jobId });
    expect(preview.canPurge).toBe(true);
    expect(preview.filesToDelete).toBe(1);

    await purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason: `${scope}-mp`, idempotencyKey: idk() });
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("ENOENT");
    expect(await statNoThrow(path.join(tmpRoot, ...other.key.split("/")))).toBe("exists");
    expect(await prisma.media.findUnique({ where: { id: other.id } })).not.toBeNull();
    expect(await prisma.user.findUnique({ where: { id: owner } })).not.toBeNull();
  });

  it("4. live 其它表引用相同 storageKey 时 preview blocked / purge 409 且不删文件不清 backup；解除引用后可继续", async () => {
    const owner = await makeUser("p4");
    const petId = await makePet(owner, "ref");
    const media = await makeMedia(owner);
    await writePrivateFile(media.key);
    const jobId = await softDelete("media", media.id);

    // 制造 live 引用：另一条 media 记录复用同 storageKey（唯一约束前用 create->update）
    const holder = await prisma.media.create({ data: { ownerId: owner, storageKey: `${scope}-holder-${randomUUID()}`, mimeType: "image/png", sizeBytes: 8 } });
    created.mediaIds.push(holder.id);
    await prisma.media.update({ where: { id: holder.id }, data: { storageKey: media.key } });

    const preview = await previewPermanentDelete(superActor(), "media", media.id, { jobId });
    expect(preview.canPurge).toBe(false);
    expect(preview.blockedReasons.join("|")).toMatch(/共享/);

    await expect(
      purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason: `${scope}-shared`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("exists");
    const still = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(still.status).toBe("EXECUTED");
    expect(still.backup).not.toBeNull();

    // 解除引用后可继续
    await prisma.media.update({ where: { id: holder.id }, data: { storageKey: `${scope}-free-${randomUUID()}` } });
    const okPreview = await previewPermanentDelete(superActor(), "media", media.id, { jobId });
    expect(okPreview.canPurge).toBe(true);
    const done = await purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason: `${scope}-freed`, idempotencyKey: idk() });
    expect(done.purged).toBe(true);
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("ENOENT");
  });

  it("5. SUPPORT 伪称 SUPER：DB 身份不符被拒（403）", async () => {
    const owner = await makeUser("p5");
    const petId = await makePet(owner, "support-pet");
    const jobId = await softDelete("pets", petId);
    const fake = { id: actorIds.support, role: "SUPER" } as unknown as SuperActor;
    await expect(previewPermanentDelete(fake, "pets", petId, { jobId })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      purgeDeletedRecord(fake, "pets", petId, { jobId, confirmation: petId, reason: `${scope}-fake`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    expect(await prisma.pet.findUnique({ where: { id: petId } })).toBeNull();
  });

  it("6. fs unlink 一次 EACCES（其余真实）：source PURGING、永久 RETRYABLE、manifest 保留、同 key retry 成功后文件真消失", async () => {
    const owner = await makeUser("p6");
    const media = await makeMedia(owner);
    await writePrivateFile(media.key);
    const jobId = await softDelete("media", media.id);
    const reason = `${scope}-eacces`;
    const key = idk();

    // 通过 fs/promises unlink 的 hoisted mock 注入一次 EACCES；不改变任何业务函数。
    fault.unlinkEacces = 1;
    try {
      await expect(
        purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason, idempotencyKey: key }),
      ).rejects.toMatchObject({ httpStatus: 409 });
    } finally {
      fault.unlinkEacces = 0;
    }

    const src = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(src.status).toBe("PURGING");
    const srcBound = src.input as { purgeJobId?: string };
    const perm = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: srcBound.purgeJobId! } });
    expect(perm.status).toBe("RETRYABLE");
    expect((perm.input as { manifest?: { keys?: string[] } }).manifest?.keys).toContain(media.key);
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("exists");

    // 不可列为可恢复
    const preview = await previewPermanentDelete(superActor(), "media", media.id, { jobId });
    expect(preview.canPurge).toBe(true);
    expect(preview.warnings.join("|")).toMatch(/重试/);

    // 同 key 重试 -> 成功，文件真消失
    const ok = await purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason, idempotencyKey: key });
    expect(ok.purged).toBe(true);
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("ENOENT");
  });

  it("7. 恢复后的活目标不能 purge（preview 拒绝 / purge 409）", async () => {
    const owner = await makeUser("p7");
    const petId = await makePet(owner, "revive");
    const jobId = await softDelete("pets", petId);
    await restoreDelete(superActor(), "pets", petId, { jobId, reason: `${scope}-revive`, idempotencyKey: idk() });
    expect(await prisma.pet.findUnique({ where: { id: petId } })).not.toBeNull();
    const preview = await previewPermanentDelete(superActor(), "pets", petId, { jobId });
    expect(preview.canPurge).toBe(false);
    await expect(
      purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: petId, reason: `${scope}-revive-purge`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(await prisma.pet.findUnique({ where: { id: petId } })).not.toBeNull();
  });

  it("8. 错误 confirmation 被拒绝（400），不改变任何状态", async () => {
    const owner = await makeUser("p8");
    const petId = await makePet(owner, "badconfirm");
    const jobId = await softDelete("pets", petId);
    await expect(
      purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: "not-the-id", reason: `${scope}-bad`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 400 });
    const job = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe("EXECUTED");
    expect(job.backup).not.toBeNull();
  });

  it("9. unsafe traversal：__testing.unlinkFile 不越界，仅对根内文件生效", async () => {
    const outside = path.join(os.tmpdir(), `${scope}-outside-${randomUUID()}.txt`);
    await writeFile(outside, "outside");
    const escape = await __testing.unlinkFile(tmpRoot, `../${path.basename(outside)}`);
    expect(escape.status === "unsafe" || escape.status === "failed" || escape.status === "missing").toBe(true);
    expect((await readFile(outside, "utf8"))).toBe("outside");
    await rm(outside, { force: true });

    const insideKey = `${scope}/inside/${randomUUID()}.txt`;
    const inside = await writePrivateFile(insideKey);
    const done = await __testing.unlinkFile(tmpRoot, insideKey);
    expect(done.status).toBe("deleted");
    expect(await statNoThrow(inside.abs)).toBe("ENOENT");
  });

  it("10. 首删 EACCES 后同 key 重试遇共享 409（source PURGING+manifest 保留、文件仍在、source 非 PURGED）；删除共享方后重试 purged 且文件 ENOENT", async () => {
    const owner = await makeUser("p10");
    const media = await makeMedia(owner);
    await writePrivateFile(media.key);
    const jobId = await softDelete("media", media.id);
    const reason = `${scope}-eacces-shared`;
    const key = idk();

    fault.unlinkEacces = 1;
    try {
      await expect(
        purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason, idempotencyKey: key }),
      ).rejects.toMatchObject({ httpStatus: 409 });
    } finally {
      fault.unlinkEacces = 0;
    }

    const src = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(src.status).toBe("PURGING");
    const srcBound = src.input as { purgeJobId?: string };
    expect(srcBound.purgeJobId).toBeTruthy();
    const perm = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: srcBound.purgeJobId! } });
    expect(perm.status).toBe("RETRYABLE");
    expect((perm.input as { manifest?: { keys?: string[] } }).manifest?.keys).toContain(media.key);
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("exists");

    // 创建第二 media 复用同 storageKey，形成共享引用
    const holder = await prisma.media.create({ data: { ownerId: owner, storageKey: `${scope}-tmp-${randomUUID()}`, mimeType: "image/png", sizeBytes: 8 } });
    created.mediaIds.push(holder.id);
    await prisma.media.update({ where: { id: holder.id }, data: { storageKey: media.key } });

    // 同 key 重试 -> 共享 409，文件仍在、source 非 PURGED
    await expect(
      purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason, idempotencyKey: key }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("exists");
    const srcAfter = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(srcAfter.status).not.toBe("PURGED");

    // 删除唯一第二 media 后，原 key 不再共享
    await prisma.media.delete({ where: { id: holder.id } });
    created.mediaIds = created.mediaIds.filter((id) => id !== holder.id);

    const ok = await purgeDeletedRecord(superActor(), "media", media.id, { jobId, confirmation: media.id, reason, idempotencyKey: key });
    expect(ok.purged).toBe(true);
    expect(await statNoThrow(path.join(tmpRoot, ...media.key.split("/")))).toBe("ENOENT");
  });

  it("11. 已软删的 Pet 仍被 DEMO_DATASET_RESET 备份持有 -> preview blocked / purge 409 / 原 backup 仍在", async () => {
    const owner = await makeUser("p11");
    const petId = await makePet(owner, "demo-reset");
    const original = await prisma.pet.findUniqueOrThrow({ where: { id: petId } });
    const jobId = await softDelete("pets", petId);

    const demo = await prisma.dataMaintenanceJob.create({
      data: {
        kind: "DEMO_DATASET_RESET",
        status: "COMPLETED",
        createdByAdminId: actorIds.super,
        requestKey: `${scope}-demo-reset-${randomUUID()}`,
        input: {} as Prisma.InputJsonValue,
        backup: { rows: [{ model: "Pet", data: JSON.parse(JSON.stringify(original)) }] } as Prisma.InputJsonValue,
        preview: {} as Prisma.InputJsonValue,
      },
    });
    created.jobIds.push(demo.id);

    const preview = await previewPermanentDelete(superActor(), "pets", petId, { jobId });
    expect(preview.canPurge).toBe(false);

    await expect(
      purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: petId, reason: `${scope}-demo-reset-purge`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    const still = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(still.status).toBe("EXECUTED");
    expect(still.backup).not.toBeNull();
  });

  it("12. 已软删的 Pet 仍被正常 DELETE_* 重叠任务（RESTORED）持有 -> preview blocked / purge 409 / 原 backup 仍在", async () => {
    const owner = await makeUser("p12");
    const petId = await makePet(owner, "overlap-delete");
    const original = await prisma.pet.findUniqueOrThrow({ where: { id: petId } });
    const jobId = await softDelete("pets", petId);

    const overlap = await prisma.dataMaintenanceJob.create({
      data: {
        kind: "DELETE_PREVIEW:pets",
        status: "RESTORED",
        createdByAdminId: actorIds.super,
        requestKey: `${scope}-overlap-${randomUUID()}`,
        input: { id: petId } as Prisma.InputJsonValue,
        backup: { rows: [{ model: "Pet", data: JSON.parse(JSON.stringify(original)) }] } as Prisma.InputJsonValue,
        preview: {} as Prisma.InputJsonValue,
      },
    });
    created.jobIds.push(overlap.id);

    const preview = await previewPermanentDelete(superActor(), "pets", petId, { jobId });
    expect(preview.canPurge).toBe(false);

    await expect(
      purgeDeletedRecord(superActor(), "pets", petId, { jobId, confirmation: petId, reason: `${scope}-overlap-purge`, idempotencyKey: idk() }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    const still = await prisma.dataMaintenanceJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(still.status).toBe("EXECUTED");
    expect(still.backup).not.toBeNull();
  });
});

afterEach(() => {
  // 避免故障计数泄漏污染后续 case（尤其 case9 的真实 unlink）。
  fault.unlinkEacces = 0;
});

afterAll(async () => {
  try {
    // 按依赖顺序清理本文件 scope 名单
    if (created.jobIds.length > 0 || created.adminIds.length > 0) {
      const jobs = await prisma.dataMaintenanceJob.findMany({
        where: {
          OR: [
            { id: { in: created.jobIds } },
            { createdByAdminId: { in: created.adminIds } },
            { requestKey: { startsWith: scope } },
          ],
        },
        select: { id: true, input: true },
      });
      const allJobIds = jobs.map((j) => j.id);
      await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: allJobIds } } });
    }
    if (created.adminIds.length > 0) {
      await prisma.adminActionLog.deleteMany({ where: { adminId: { in: created.adminIds } } });
      await prisma.managedRecordState.deleteMany({ where: { changedByAdminId: { in: created.adminIds } } });
      await prisma.adminSession.deleteMany({ where: { adminId: { in: created.adminIds } } });
    }
    if (created.mediaIds.length > 0) {
      await prisma.pet.updateMany({ where: { id: { in: created.petIds }, avatarMediaId: { in: created.mediaIds } }, data: { avatarMediaId: null } });
      await prisma.media.deleteMany({ where: { id: { in: created.mediaIds } } });
    }
    if (created.petIds.length > 0) {
      await prisma.petCaretaker.deleteMany({ where: { petId: { in: created.petIds } } });
      await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.careEntry.deleteMany({ where: { pet: { ownerId: { in: created.userIds } } } });
      await prisma.walletEntry.deleteMany({ where: { userId: { in: created.userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
    if (created.adminIds.length > 0) {
      await prisma.adminAccount.deleteMany({ where: { id: { in: created.adminIds } } });
    }
    if (tmpRoot) await rm(tmpRoot, { recursive: true, force: true });
  } finally {
    if (prevStorage === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = prevStorage;
  }
});
