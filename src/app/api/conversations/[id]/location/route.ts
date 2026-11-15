import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { serviceAddressSelectionSchema } from "@/lib/contracts/service-address";
import { requireCurrentUser } from "@/server/auth/session";
import { addressReference, markServiceAddressUsed, readOwnedServiceAddress } from "@/server/addresses";
import { conversationServices } from "@/server/conversation/runtime";
import { selectProductOrderAddress } from "@/server/orders/product-system";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = serviceAddressSelectionSchema.parse(await request.json());
    const address = await readOwnedServiceAddress(user.id, input.addressId);
    const current = await conversationServices.readConversation(id, user.id);
    let conversation;
    if (current.orderId) {
      await selectProductOrderAddress(current.orderId, user.id, address.id);
      conversation = await conversationServices.readConversation(id, user.id);
    } else {
      conversation = await conversationServices.setServiceLocation({ conversationId: id, actorId: user.id,
        serviceAddressRef: addressReference(address.id), district: address.district });
      await markServiceAddressUsed(user.id, address.id);
    }
    return jsonOk({ conversation });
  } catch (error) { return handleError(error); }
}

