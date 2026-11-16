import { careContractInputSchema, draftCareContractToolResultSchema, orderContextSchema, toolContracts, type CareContractDomainServices } from "@/lib/contracts";
import { generateCareContract, validateCareContractSnapshot } from "@/server/ai/care-contract";
import type { LlmAdapter } from "@/server/ai/llm";
import type { AgentToolHandler } from "./coordinator";

/** Inject into the B1 coordinator so successful/failed writes receive its action audit. */
export function createDraftCareContractTool(services: CareContractDomainServices, adapter?: LlmAdapter): AgentToolHandler {
  return async (raw, execution) => {
    const args = toolContracts.draft_care_contract.input.parse(raw);
    if (args.orderId !== execution.event.orderId) throw new Error("CARE_CONTRACT_SCOPE_MISMATCH");
    let input;
    try {
      const order = orderContextSchema.parse(await services.readOrderContext(args.orderId, execution.event.actorId));
      input = careContractInputSchema.parse(await services.readCareContractInput(args.orderId, execution.event.actorId));
      if (order.orderId !== args.orderId || input.order.orderId !== args.orderId || input.order.ownerId !== order.ownerId || input.order.petId !== order.petId || input.order.status !== order.status || input.order.contractVersion !== order.contractVersion) throw new Error("scope mismatch");
    } catch { throw new Error("CARE_CONTRACT_INPUT_NOT_AUTHORIZED"); }
    const result = await generateCareContract(input, adapter);
    validateCareContractSnapshot(result.draft, input);
    try {
      const saved = await services.writeContractDraft(args.orderId, execution.event.actorId, result.draft, execution.idempotencyKey);
      if (saved.version !== result.draft.version) throw new Error("version mismatch");
      return draftCareContractToolResultSchema.parse({ ...saved, ...result });
    } catch { throw new Error("CARE_CONTRACT_SAVE_FAILED"); }
  };
}
