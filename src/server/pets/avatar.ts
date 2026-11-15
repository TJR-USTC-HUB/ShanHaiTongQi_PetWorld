import { AuthError } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { requirePetOwner } from "@/server/pets/permissions";

export async function setPetAvatar(ownerId: string, petId: string, mediaId: string) {
  const pet = await requirePetOwner(ownerId, petId);
  const media = await prisma.media.findFirst({
    where: { id: mediaId, ownerId, petId, mimeType: { startsWith: "image/" } },
    select: { id: true },
  });
  if (!media) throw new AuthError("FORBIDDEN", "只能选用这只宠物已上传的照片");
  if (pet.avatarMediaId === media.id) return pet;
  return prisma.pet.update({ where: { id: pet.id }, data: { avatarMediaId: media.id } });
}
