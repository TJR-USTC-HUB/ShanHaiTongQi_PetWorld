/**
 * 证据照片的拍摄时间规则（确定性，不依赖模型）。
 * 拍摄时间来自手机：站内相机用设备时钟，系统相机/水印相机用照片 EXIF 或文件修改时间。
 * 它和服务器接收时间（receivedAt）分开保存：设备时钟可以被改，所以只能“核对一致性”，不能当作防伪。
 */
export const MIN_BEFORE_AFTER_GAP_MS = 20_000;       // 前后图至少相隔 20 秒，才算不同时间
export const MAX_CAPTURE_SKEW_MS = 10 * 60_000;      // 相机类照片：拍摄时间与服务器接收时间最多差 10 分钟
export const MAX_FUTURE_MS = 2 * 60_000;             // 拍摄时间不得晚于现在 2 分钟以上

export type CapturedAtSource = "DEVICE_CLOCK" | "EXIF" | "FILE_MODIFIED";
export const capturedAtSources: readonly CapturedAtSource[] = ["DEVICE_CLOCK", "EXIF", "FILE_MODIFIED"];
/** 现场相机类来源：站内相机与系统相机（含水印相机）。相册演示上传不参与强制核对。 */
const CAMERA_SOURCE_STATES = new Set(["CAPTURE_FLOW_BOUND", "SYSTEM_CAMERA"]);

export type TimedEvidence = { evidenceRole: string; sourceState: string; capturedAt: Date | null; receivedAt: Date };
export type CaptureTimeResult = { findings: string[]; state?: "INSUFFICIENT" | "INCONSISTENT"; reason?: string };

/** 校验上传时带来的拍摄时间：必须是合法时间，且不晚于现在 2 分钟以上。返回 null 表示不可用。 */
export function normalizeCapturedAt(raw: string | undefined, now: Date): Date | null {
  if (!raw) return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return null;
  if (at.getTime() > now.getTime() + MAX_FUTURE_MS) return null;
  return at;
}

const roleLabel: Record<string, string> = { BEFORE: "前图", AFTER: "后图", SINGLE: "单张照片" };
const latest = <T extends TimedEvidence>(items: T[], role: string) => items.filter((item) => item.evidenceRole === role).at(-1);

/**
 * 1. 相机类照片的拍摄时间与服务器接收时间相差过大 → 与约定不一致（设备时钟不可信，需要确认）。
 * 2. 同一任务的前图和后图拍摄时间必须不同（间隔至少 20 秒）→ 否则证据不足，要求重新拍后图。
 * 3. 没有拍摄时间的照片只留“拍摄时间未核验”的记录，不阻断。
 */
export function evaluateCaptureTimes(evidences: TimedEvidence[]): CaptureTimeResult {
  const findings: string[] = [];
  const camera = evidences.filter((item) => CAMERA_SOURCE_STATES.has(item.sourceState));
  const skewed = camera.find((item) => item.capturedAt && Math.abs(item.capturedAt.getTime() - item.receivedAt.getTime()) > MAX_CAPTURE_SKEW_MS);
  if (skewed) {
    findings.push(`CAPTURE_TIME_SKEW:${skewed.evidenceRole}`);
    return { findings, state: "INCONSISTENT", reason: `${roleLabel[skewed.evidenceRole] ?? "照片"}的拍摄时间与服务器接收时间相差超过 10 分钟，手机时间可能不准，需要确认` };
  }
  const before = latest(evidences, "BEFORE"); const after = latest(evidences, "AFTER");
  if (before && after) {
    if (before.capturedAt && after.capturedAt && CAMERA_SOURCE_STATES.has(before.sourceState) && CAMERA_SOURCE_STATES.has(after.sourceState)) {
      const gap = after.capturedAt.getTime() - before.capturedAt.getTime();
      if (gap < MIN_BEFORE_AFTER_GAP_MS) {
        findings.push("PHOTO_TIMES_NOT_DISTINCT");
        return { findings, state: "INSUFFICIENT", reason: "前图和后图的拍摄时间需要不同（至少相隔 20 秒），请在完成操作后重新拍摄后图" };
      }
      findings.push(`PHOTO_TIMES_DISTINCT:${Math.round(gap / 1000)}s`);
    } else findings.push("PHOTO_TIME_UNVERIFIED");
  } else if (evidences.some((item) => !item.capturedAt)) findings.push("PHOTO_TIME_UNVERIFIED");
  return { findings };
}
