import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { V5ApiError } from "@/lib/auth/guard";
import { MANAGED_RESOURCES, getManagedResource, resourceMetadata, type ManagedResource } from "@/server/admin/data-catalog";

type ModelMap = Prisma.DMMF.Datamodel["models"];

function modelByName(delegate: string) {
  const models = (Prisma.dmmf.datamodel as Prisma.DMMF.Datamodel).models as ModelMap;
  return models.find((model) => model.name.charAt(0).toLowerCase() + model.name.slice(1) === delegate);
}

const FORBIDDEN_KEYS = [
  "tokenHash",
  "passwordHash",
  "password",
  "secret",
  "phoneCiphertext",
  "phoneLookupHmac",
  "pkceVerifierCiphertext",
  "encryptionKeyVersion",
  "resultPayloadHash",
  "browserBindingHash",
  "payloadSha256",
  "rawProfile",
  "openId",
  "unionId",
  "payerOpenId",
  "encrypted",
  "credential",
];

const FORBIDDEN_MEDIA_KEYS = ["storageKey", "storagekey", "rawStorageKey", "sha256", "originalObjectKey", "previewObjectKey"];

// 领域创建（非通用后台新建）在专用流程里填充的字段白名单：这些字段无需可人工填写。
// 典型：会话上下文、订单草稿、贴纸编码、生成来源标记等由领域服务产出。
const GENERATED_FIELDS_WHITELIST = new Map<string, Set<string>>([
  ["conversations", new Set(["context", "petDrafts"])],
  ["orders", new Set(["requestParsed", "addressRef", "serviceAddressSnapshot", "pricingSnapshot"])],
  ["orders", new Set(["requestParsed", "addressRef", "serviceAddressSnapshot", "pricingSnapshot"])],
  ["postcards", new Set(["sourceType", "sourceRefId", "modelMode", "profileVersion"])],
  ["moments", new Set(["twinId", "code"])],
  ["pocket-twins", new Set(["mode"])],
  ["users", new Set<string>()],
  ["pets", new Set<string>()],
  ["addresses", new Set<string>()],
  ["providers", new Set<string>()],
  ["provider-applications", new Set<string>()],
]);

describe("admin managed resource catalog", () => {
  it("references real Prisma model delegates", () => {
    for (const resource of MANAGED_RESOURCES) {
      expect(modelByName(resource.model)).toBeDefined();
    }
  });

  it("exposes fields that exist on their Prisma models", () => {
    for (const resource of MANAGED_RESOURCES) {
      const model = modelByName(resource.model)!;
      const fieldNames = new Set(model.fields.map((field) => field.name));
      for (const field of resource.fields) {
        expect(fieldNames.has(field.key)).toBe(true);
      }
      for (const column of resource.columns) {
        expect(fieldNames.has(column.key)).toBe(true);
      }
      for (const field of resource.searchFields) {
        expect(fieldNames.has(field)).toBe(true);
      }
    }
  });

  it("represents every required scalar without default for creatable resources (excluding domain-generated fields whitelist)", () => {
    for (const resource of MANAGED_RESOURCES.filter((item) => item.canCreate)) {
      const model = modelByName(resource.model)!;
      const whitelist = GENERATED_FIELDS_WHITELIST.get(resource.key) ?? new Set<string>();
      const requiredNoDefault = model.fields.filter(
        (field) =>
          !field.isId &&
          field.kind !== "object" &&
          !field.isList &&
          !field.hasDefaultValue &&
          !field.isUpdatedAt &&
          field.isRequired &&
          !whitelist.has(field.name),
      );
      for (const field of requiredNoDefault) {
        const represented = resource.fields.some((candidate) => candidate.key === field.name && (!candidate.readOnly || candidate.createOnly === true));
        expect({ resource: resource.key, field: field.name, represented }).toEqual({ resource: resource.key, field: field.name, represented: true });
      }
    }
  });

  it("never exposes forbidden secret fields", () => {
    const forbidden = new Set(FORBIDDEN_KEYS.map((key) => key.toLowerCase()));
    for (const resource of MANAGED_RESOURCES) {
      for (const field of resource.fields) {
        expect(forbidden.has(field.key.toLowerCase())).toBe(false);
      }
    }
  });

  it("resolves known resources and rejects unknown keys", () => {
    const users = getManagedResource("users");
    expect(users.label).toBe("用户");
    expect(users.model).toBe("user");
    expect(getManagedResource("orders").label).toBe("订单");
    expect(getManagedResource("contracts").model).toBe("careContractV13");
    expect(() => getManagedResource("does-not-exist")).toThrow(V5ApiError);
    try {
      getManagedResource("does-not-exist");
    } catch (error) {
      expect((error as V5ApiError).code).toBe("NOT_FOUND");
      expect((error as V5ApiError).httpStatus).toBe(404);
    }
  });

  it("does not allow raw immutable financial or evidence creation", () => {
    const noCreate = ["wallet-entries", "payment-orders", "evidences", "verifications", "contracts", "reports"];
    for (const key of noCreate) {
      expect(getManagedResource(key).canCreate).toBe(false);
    }
  });

  it("keeps users fields free of wallet and session management", () => {
    const users: ManagedResource = getManagedResource("users");
    expect(users.fields.some((field) => field.key === "walletCents")).toBe(false);
    expect(users.fields.some((field) => field.key === "displayName" && field.required === true)).toBe(true);
    expect(users.fields.some((field) => field.key === "phone" && !field.readOnly)).toBe(true);
  });

  it("returns defensive metadata copies", () => {
    const metadata = resourceMetadata(getManagedResource("orders"));
    expect(metadata.key).toBe("orders");
    expect(metadata.fields).not.toBe(getManagedResource("orders").fields);
    expect(metadata.fields.some((field) => field.key === "status" && field.readOnly === true)).toBe(true);
  });

  it("keeps the previous 23 resources unchanged in key set", () => {
    const expectedBase = [
      "users",
      "providers",
      "provider-applications",
      "pets",
      "addresses",
      "conversations",
      "orders",
      "contracts",
      "visits",
      "tasks",
      "evidences",
      "verifications",
      "reports",
      "complaints",
      "wallet-entries",
      "payment-orders",
      "postcards",
      "moments",
      "voices",
      "pocket-assets",
      "pocket-twins",
      "knowledge-cards",
      "admin-audit",
    ];
    for (const key of expectedBase) {
      expect(getManagedResource(key)).toBeDefined();
    }
    expect(MANAGED_RESOURCES.length).toBe(expectedBase.length + 2);
  });

  it("maps the media resource against the real Prisma model", () => {
    const media = getManagedResource("media");
    const model = modelByName(media.model)!;
    expect(model.name).toBe("Media");
    const fieldNames = new Set(model.fields.map((field) => field.name));

    for (const required of ["id", "ownerId", "petId", "mimeType", "sizeBytes", "createdAt"]) {
      expect(fieldNames.has(required)).toBe(true);
    }
    expect(media.titleField).toBe("id");
    expect(media.fields.find((field) => field.key === "ownerId")?.resource).toBe("users");
    expect(media.fields.find((field) => field.key === "petId")?.resource).toBe("pets");
    expect(media.fields.some((field) => field.key === "sizeBytes" && field.type === "number")).toBe(true);

    const columnKeys = media.columns.map((column) => column.key);
    for (const required of ["ownerId", "petId", "mimeType", "sizeBytes", "createdAt"]) {
      expect(columnKeys).toContain(required);
    }
  });

  it("maps the provider-documents resource against the real Prisma model", () => {
    const doc = getManagedResource("provider-documents");
    const model = modelByName(doc.model)!;
    expect(model.name).toBe("ProviderDocument");
    const fieldNames = new Set(model.fields.map((field) => field.name));

    expect(doc.titleField).toBe("originalName");
    expect(doc.fields.find((field) => field.key === "applicantId")?.resource).toBe("users");
    expect(doc.fields.find((field) => field.key === "applicationId")?.resource).toBe("provider-applications");
    expect(doc.fields.find((field) => field.key === "providerId")?.resource).toBe("providers");

    for (const key of ["originalName", "mimeType", "sizeBytes", "issuedAt", "expiresAt", "status"]) {
      expect(fieldNames.has(key)).toBe(true);
    }

    const columnKeys = doc.columns.map((column) => column.key);
    for (const required of ["applicantId", "applicationId", "type", "status", "mimeType", "createdAt"]) {
      expect(columnKeys).toContain(required);
    }
  });

  it("never leaks raw storage keys for media or provider documents", () => {
    const forbidden = new Set(FORBIDDEN_MEDIA_KEYS.map((key) => key.toLowerCase()));
    for (const key of ["media", "provider-documents"]) {
      const resource = getManagedResource(key);
      const metadata = resourceMetadata(resource);
      expect(metadata.fields.some((field) => forbidden.has(field.key.toLowerCase()))).toBe(false);
      expect(metadata.columns.some((column) => forbidden.has(column.key.toLowerCase()))).toBe(false);
      expect(metadata.searchFields.some((field) => forbidden.has(field.toLowerCase()))).toBe(false);
      expect(JSON.stringify(metadata)).not.toMatch(/storageKey|rawStorageKey|sha256/i);
    }
  });

  it("treats media and provider documents as immutable original files with authorized delete", () => {
    for (const key of ["media", "provider-documents"]) {
      const resource = getManagedResource(key);
      expect(resource.canCreate).toBe(false);
      expect(resource.canArchive).toBe(false);
      expect(resource.canDisable).toBe(false);
      // 受控删除已授权：DB 记录可删除（原文件/存储不可覆盖），保持秘密/原件字段只读。
      expect(resource.canDelete).toBe(true);
      expect(resource.domain).toMatch(/原始|不可覆盖|文件查看器/);
      const secretFields = new Set(["storageKey", "sha256", "originalObjectKey", "previewObjectKey"]);
      for (const field of resource.fields) {
        if (secretFields.has(field.key)) {
          expect(field.readOnly).toBe(true);
        }
      }
      // 非可见性字段必须只读；可见性(visibility)是唯一允许可改的字段。
      for (const field of resource.fields) {
        if (field.key === "visibility") continue;
        expect(field.readOnly).toBe(true);
      }
    }
  });

  it("returns defensive metadata for media and provider documents", () => {
    for (const key of ["media", "provider-documents"]) {
      const metadata = resourceMetadata(getManagedResource(key));
      expect(metadata.fields).not.toBe(getManagedResource(key).fields);
      expect(metadata).toMatchObject({ canCreate: false, canArchive: false, canDisable: false, canDelete: true });
    }
  });
});
