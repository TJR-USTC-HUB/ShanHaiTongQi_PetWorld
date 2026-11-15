import { z } from "zod";

export const serviceDistrictSchema = z.enum(["海淀区", "朝阳区"]);
export const serviceAddressLabelSchema = z.enum(["家", "公司", "其他"]);
export const serviceAddressInputSchema = z.object({
  label: serviceAddressLabelSchema,
  district: serviceDistrictSchema,
  detail: z.string().trim().min(5, "请填写楼栋、单元及门牌等详细地址").max(160),
  isDefault: z.boolean().default(false),
}).strict();
export const serviceAddressUpdateSchema = serviceAddressInputSchema.partial().refine(
  (value) => Object.keys(value).length > 0, "请至少修改一项地址信息",
);
export const serviceAddressSelectionSchema = z.object({ addressId: z.string().min(1).max(200) }).strict();
export const serviceAddressViewSchema = serviceAddressInputSchema.extend({
  id: z.string().min(1),
  city: z.literal("北京市"),
  lastUsedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
}).strict();
export type ServiceAddressInput = z.input<typeof serviceAddressInputSchema>;
export type ServiceAddressView = z.infer<typeof serviceAddressViewSchema>;
