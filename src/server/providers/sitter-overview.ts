import { prisma } from "@/server/db";
import { getLatestProviderApplication } from "@/server/providers";
import { listProviderTaskOffers } from "@/server/orders/product-system";
import { isDemoPassEnabled } from "@/server/demo-runtime";

/** Sitter-only read model. Order detail and state changes still use the order domain. */
export async function getSitterOverview(user: { id: string; displayName: string; phone?: string | null }) {
  const application = await getLatestProviderApplication(user.id);
  const profile = await prisma.providerProfile.findFirst({ where: { userId: user.id }, select: {
    id: true, status: true, isListed: true, businessName: true, districts: true,
    serviceTypes: true, species: true, priceText: true, bio: true, upheldComplaintCount: true,
    latitude: true, longitude: true, serviceRadiusM: true,
  } });
  const orders = profile ? await prisma.order.findMany({ where: {
    providerId: profile.id,
    status: { in: ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED"] },
  }, select: {
    id: true, status: true, source: true, serviceType: true, district: true,
    priceCents: true, createdAt: true, updatedAt: true,
    pet: { select: { name: true, species: true } },
    visitsV13: { select: { id: true, checkinState: true, checkoutState: true }, take: 1 },
    billingEntriesV13: { select: { providerShareCents: true, state: true }, take: 1 },
  }, orderBy: { updatedAt: "desc" }, take: 100 }) : [];
  const offers = profile?.status === "approved" && profile.isListed ? await listProviderTaskOffers(user.id) : null;
  const recommended = offers?.recommended.filter((offer) => !offer.providerId) ?? [];
  return {
    user: { id: user.id, displayName: user.displayName, phone: user.phone ?? null },
    application, profile, recommended, orders, features: { demoUpload: await isDemoPassEnabled() },
  };
}
