import { LoginForm } from "@/components/LoginForm";
import { safeLoginReturn } from "@/lib/auth-navigation";
import "@/styles/owner-entry.css";

const LOGIN_ERRORS: Record<string, string> = {
  invalid: "请输入有效的手机号和 6 位数字验证码",
  code: "验证码不正确，请重新输入",
  inactive: "账号当前不可登录，请联系客服",
  unavailable: "登录服务暂时不可用，请稍后重试",
};

type LoginSearchParams = { next?: string | string[]; loginError?: string | string[] };

function first(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** 服务端包装：读取查询参数后渲染渐进增强的登录表单。 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<LoginSearchParams> }) {
  const params = await searchParams;
  const returnTo = safeLoginReturn(first(params.next), "/mobile/home");
  const errorCode = first(params.loginError);
  const initialError = errorCode && Object.prototype.hasOwnProperty.call(LOGIN_ERRORS, errorCode) ? LOGIN_ERRORS[errorCode] : "";
  return <LoginForm initialError={initialError} returnTo={returnTo} />;
}
