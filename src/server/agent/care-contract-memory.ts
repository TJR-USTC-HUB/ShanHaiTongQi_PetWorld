import { createHash, randomUUID } from "node:crypto";
import { careContractInputSchema, personalizedCareContractSchema, type CareContractDomainServices, type CareContractDraft, type CareContractInput, type PersonalizedCareContract } from "@/lib/contracts";
import { hashCareContract, validateCareContractSnapshot } from "@/server/ai/care-contract";

/** Explicit development/test fake. A supplies database transactions, version allocation and durable idempotency. */
export class MemoryCareContractDomainServices implements CareContractDomainServices {
  readonly kind = "memory-fake";
  private readonly inputs = new Map<string, CareContractInput>();
  private readonly versions = new Map<string, Array<{ contractId: string; draft: PersonalizedCareContract }>>();
  private readonly receipts = new Map<string, { digest: string; contractId: string; version: number }>();
  constructor(inputs: unknown[]) {
    for (const raw of inputs) {
      const input = careContractInputSchema.parse(raw);
      this.inputs.set(input.order.orderId, structuredClone(input));
    }
  }
  private owned(orderId: string, actorId: string) {
    const input = this.inputs.get(orderId);
    if (!input || input.order.ownerId !== actorId) throw new Error("CARE_CONTRACT_FORBIDDEN");
    return input;
  }
  private nextVersion(input: CareContractInput): number {
    return Math.max(input.nextVersion - 1, input.order.contractVersion ?? 0, ...(this.versions.get(input.order.orderId) ?? []).map((item) => item.draft.version)) + 1;
  }
  async readOrderContext(orderId: string, actorId: string) { return structuredClone(this.owned(orderId, actorId).order); }
  async readCareContractInput(orderId: string, actorId: string) {
    const input = this.owned(orderId, actorId);
    return structuredClone({ ...input, nextVersion: this.nextVersion(input) });
  }
  async writeContractDraft(orderId: string, actorId: string, raw: CareContractDraft, idempotencyKey: string) {
    const input = this.owned(orderId, actorId);
    const draft = personalizedCareContractSchema.parse(raw);
    const digest = createHash("sha256").update(JSON.stringify({ orderId, actorId, draft })).digest("hex");
    const previous = this.receipts.get(idempotencyKey);
    if (previous) {
      if (previous.digest !== digest) throw new Error("CARE_CONTRACT_IDEMPOTENCY_CONFLICT");
      return { contractId: previous.contractId, version: previous.version };
    }
    if (draft.orderId !== orderId || draft.petId !== input.pet.petId || draft.version !== this.nextVersion(input) || draft.contentHash !== hashCareContract(draft)) throw new Error("CARE_CONTRACT_VERSION_OR_SCOPE_CONFLICT");
    validateCareContractSnapshot(draft, input);
    // No await between revision validation and mutation: emulate an atomic insert-only transaction.
    const contractId = `contract-${randomUUID()}`;
    this.versions.set(orderId, [...(this.versions.get(orderId) ?? []), { contractId, draft: structuredClone(draft) }]);
    this.receipts.set(idempotencyKey, { digest, contractId, version: draft.version });
    return { contractId, version: draft.version };
  }
  async readDrafts(orderId: string, actorId: string) {
    this.owned(orderId, actorId);
    return structuredClone(this.versions.get(orderId) ?? []);
  }
}
