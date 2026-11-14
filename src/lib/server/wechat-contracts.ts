export type AuthIntentStatus = "CREATED" | "READY" | "COMPLETED" | "FAILED" | "EXPIRED";
export type PaymentStatus = "CREATING" | "NOTPAY" | "PAYING" | "UNKNOWN" | "SUCCESS" | "CLOSED" | "REJECTED";
export type PaymentAction =
  | { type: "OPEN_MINIAPP"; launchUrl: string; expiresAt: string }
  | { type: "JSAPI"; appId: string; timeStamp: string; nonceStr: string; package: string; signType: "RSA"; paySign: string }
  | { type: "REDIRECT_H5"; h5Url: string; expiresAt: string };

export interface AuthIntent {
  id: string;
  status: AuthIntentStatus;
  launchUrl: string;
  expiresAt: string;
  channelId: string;
  returnRouteKey?: string;
}

export interface CreateAuthIntentInput {
  channelId: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  returnRouteKey: string;
}

export interface VerifiedIdentityResult {
  authResultId: string;
  subjectId: string;
  profileVersion: string;
  phone: { countryCode: string; nationalNumber: string; verified: boolean };
  wechatIdentity: { appId: string; openId: string; unionId: string | null };
  verifiedAt: string;
  expiresAt: string;
}

export interface ServerPaymentQuote {
  businessOrderId: string;
  clientPaymentRef: string;
  localUserRef: string;
  subjectId?: string;
  channelId: string;
  amountTotalCents: number;
  currency: "CNY";
  description: string;
  returnRouteKey: string;
}

export interface PaymentAttempt {
  paymentId: string;
  clientPaymentRef: string;
  status: PaymentStatus;
  version: string;
  action?: PaymentAction;
  expiresAt?: string;
}

export interface PaymentSnapshot extends PaymentAttempt {
  externalPaymentId?: string;
  businessOrderId?: string;
  amountTotalCents?: number;
  payerTotalCents?: number;
  currency?: "CNY";
  successTime?: string;
  evidenceType?: "WECHAT_NOTIFY_VERIFIED" | "WECHAT_QUERY_VERIFIED" | "LEGACY_RECONCILED";
  exceptionCode?: string;
}

export interface WechatEventEnvelope {
  eventId: string;
  schemaVersion: number;
  projectId: string;
  eventType: "identity.verified" | "identity.updated" | "identity.disabled" | "payment.succeeded" | "payment.closed";
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: string;
  sequence?: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

export interface WechatGatewayClient {
  createAuthIntent(input: CreateAuthIntentInput, idempotencyKey: string): Promise<AuthIntent>;
  getAuthIntent(id: string): Promise<AuthIntent>;
  consumeAuthIntent(id: string, verifier: string, idempotencyKey: string): Promise<VerifiedIdentityResult>;
  createPayment(input: ServerPaymentQuote, idempotencyKey: string): Promise<PaymentAttempt>;
  getPayment(id: string): Promise<PaymentSnapshot>;
  closePayment(id: string, idempotencyKey: string): Promise<PaymentSnapshot>;
}
