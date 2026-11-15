/** 演示账号的登录手机号（验证码是 DEV_OTP_CODE，默认 246810）。种子数据按这些号码创建，登录页不再提供快捷按钮。 */
export const DEMO_PHONES = { ADMIN: "13800000000", A: "13800000001", B: "13800000002", C: "13800000003" } as const;
export type DemoAccountKey = keyof typeof DEMO_PHONES;
