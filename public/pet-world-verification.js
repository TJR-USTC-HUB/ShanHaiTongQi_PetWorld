/* 手机端共用：把后端核验记录（ruleFindings）翻成人能看懂的展示。主人端和宠托师端共用。
 * 只做展示，不做任何判断；结论以服务端返回的 fulfillmentState 为准。 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PetWorldVerification = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const stateText = {
    SELF_REPORTED: '等待提交', EVIDENCE_SUPPORTED: '证据与任务要求相符', INSUFFICIENT: '证据不足，需要补充',
    INCONSISTENT: '与约定不一致，待确认', HUMAN_REVIEW: '等待人工复核', HUMAN_CONFIRMED: '人工已确认',
  };
  const sourceText = {
    CAPTURE_FLOW_BOUND: '站内相机', SYSTEM_CAMERA: '系统相机/水印相机', SUPPLEMENTAL_UPLOAD: '补充上传（非站内相机）',
    SOURCE_UNVERIFIED: '来源未核实', SOURCE_FLAGGED: '来源待复核',
  };
  const unavailableText = {
    VISION_DISABLED: '图片内容核验未启用', MISSING_API_KEY: '没有配置视觉模型密钥', AI_MODE_FAKE: '当前为规则模式',
    MODEL_DAILY_LIMIT: '今日模型调用额度已用完', MODEL_ORDER_LIMIT: '本单模型调用额度已用完',
    EVIDENCE_FILE_UNREADABLE: '图片文件读取失败', IMAGE_SIZE_UNSUPPORTED: '图片大小不支持',
    IMAGE_UNSUPPORTED: '当前模型不支持图片', LLM_NETWORK_ERROR: '网络不可用', MODEL_OUTPUT_UNAVAILABLE: '模型输出不可用',
    MODEL_CONFIGURATION_ERROR: '模型配置有误', MODEL_SCHEMA_INVALID: '模型输出格式不合规',
  };
  const ruleText = {
    MISSING_EVIDENCE: '缺少协议要求的证据', VALUE_MISMATCH: '填写的数值与约定不一致', HIGH_RISK_TEXT: '观察文字包含高风险描述，需要人工确认',
    ANSWER_MISSING: '缺少核验题答案', ANSWER_MISMATCH: '核验题答案与宠物档案不一致', EVIDENCE_TIME_CONFLICT: '证据接收时间不在服务时段内',
    'MODEL_MODE:MODEL': '文字理解：模型参与', 'MODEL_MODE:RULE': '文字理解：规则',
    PHOTO_TIMES_NOT_DISTINCT: '前图和后图的拍摄时间过于接近（需不同时间，至少相隔 20 秒）', PHOTO_TIME_UNVERIFIED: '拍摄时间未核验（照片没有可用的拍摄时间）',
  };
  const capturedSourceText = { DEVICE_CLOCK: '手机时钟', EXIF: '照片 EXIF', FILE_MODIFIED: '文件时间' };

  /** 把一条 ruleFindings 字符串变成 {kind, tone, icon, title, detail}。 */
  function findingView(raw) {
    const text = String(raw == null ? '' : raw);
    let m = /^VISION_(RELEVANT|IRRELEVANT|UNKNOWN):(.*?)（([^；）]*)；(.*)）$/s.exec(text);
    if (m) {
      const [, relevance, subject, model, reason] = m;
      if (relevance === 'RELEVANT') return { kind: 'vision', tone: 'ok', icon: '🖼️', title: `图片内容检查：与「${subject}」相关`, detail: `${model} · ${reason}` };
      if (relevance === 'IRRELEVANT') return { kind: 'vision', tone: 'warn', icon: '⚠️', title: `图片内容检查：没有明显看到「${subject}」`, detail: `${model} · ${reason}；请按要求补拍` };
      // Generic uncertainty: never claim the task is unaffected; defer to human review.
      return { kind: 'vision', tone: 'unknown', icon: '❔', title: `图片内容检查：无法判断是否为「${subject}」`, detail: `${model} · ${reason}；无法据此判定已完成，请人工复核或补充清晰照片` };
    }
    // Food-vision uncertainty routed to human review. Empty icon (no emoji); never infer physical state.
    m = /^VISION_UNCLEAR:(.*?)（([^；）]*)；(.*)）$/s.exec(text);
    if (m) {
      const [subject, model, reason] = [m[1], m[2], m[3]];
      return {
        kind: 'vision', tone: 'unknown', icon: '',
        title: `无法判断「${subject}」，等待人工复核`,
        detail: `${model} · ${reason}；请等待人工复核，或补充更清晰的照片`,
      };
    }
    // Legacy marker kept only for compatibility. The old wording implied the pet was physically unfed;
    // that inference is unsupported by a photo alone, so the title is corrected and the icon is dropped.
    m = /^VISION_NOT_FED:(.*?)（([^；）]*)；(.*)）$/s.exec(text);
    if (m) return { kind: 'vision', tone: 'warn', icon: '', title: '照片中未明显看到食物，请补充符合要求的照片', detail: `${m[2]} · ${m[3]}；请盛好食物后重新拍摄` };
    m = /^VISION_UNAVAILABLE:([A-Za-z_]+)/.exec(text);
    if (m) return { kind: 'vision', tone: 'off', icon: '🔍', title: '图片内容未经模型核验', detail: `${unavailableText[m[1]] || m[1]}；本次只核对了照片数量、角色和时段` };
    m = /^CAPTURE_TIME_SKEW:(.*)$/.exec(text);
    if (m) return { kind: 'time', tone: 'warn', icon: '🕒', title: '拍摄时间与服务器接收时间相差超过 10 分钟', detail: '手机时间可能不准，需要确认' };
    m = /^PHOTO_TIMES_DISTINCT:(\d+)s$/.exec(text);
    if (m) return { kind: 'time', tone: 'ok', icon: '🕒', title: '前后图是不同时间拍摄的：相隔 ' + gapText(Number(m[1]) * 1000), detail: '' };
    if (ruleText[text]) return { kind: 'rule', tone: /MODEL_MODE/.test(text) ? 'note' : 'warn', icon: /MODEL_MODE/.test(text) ? '📝' : '•', title: ruleText[text], detail: '' };
    return { kind: 'rule', tone: 'note', icon: '•', title: text, detail: '' };
  }

  function findings(verification) {
    const list = verification && Array.isArray(verification.ruleFindings) ? verification.ruleFindings : [];
    return list.map(findingView);
  }

  const toneClass = { ok: 'text-[#4F7F4A]', warn: 'text-[#B5442E]', unknown: 'text-[#8A5A17]', off: 'text-[#9A8578]', note: 'text-[#5C87A8]' };
  /** 一次核验的展示块；esc 由调用方传入（各自页面已有的转义函数）。 */
  /** 核验说明里偶尔带着模型/工具的内部字样（工具名、字段名、任务编号）：不展示，换成人话。 */
  const INTERNAL = /get_[a-z_]+|requiredRoles|missingRoles|objectiveFindings|taskId\s*[=:]|\bcmw[a-z0-9]{12,}|check_history|WAITING_RESUBMISSION|MISSING_EVIDENCE|[A-Z]{3,}_[A-Z_]{3,}/;
  function reasonLine(verification, esc) {
    const reason = verification.reason;
    if (!reason) return '';
    if (INTERNAL.test(reason)) return verification.fulfillmentState === 'INSUFFICIENT' ? '<p class="text-sm text-[#5A4638]">还没有收到该任务所需的照片或记录。</p>' : '';
    return `<p class="text-sm text-[#5A4638]">${esc(reason)}</p>`;
  }
  function html(verification, esc) {
    if (!verification) return '';
    const items = findings(verification).filter(item => item.tone !== 'ok' || item.kind === 'time');
    const state = stateText[verification.fulfillmentState] || verification.fulfillmentState || '';
    const rows = items.map(item => `<p class="text-sm leading-snug ${toneClass[item.tone] || ''}" data-finding="${esc(item.kind)}">${esc(item.icon)} ${esc(item.title)}${item.detail && item.tone !== 'warn' && item.kind !== 'time' ? `<span class="block text-[#9A8578]">${esc(item.detail)}</span>` : ''}</p>`).join('');
    return `<div class="mt-1.5 rounded-lg bg-[#FFF7EC] border border-dashed border-[#9A8578]/40 px-2 py-1.5 space-y-1" data-verification><p class="text-sm font-bold text-[#3B2B21]">核验：${esc(state)}</p>${reasonLine(verification, esc)}${rows}</div>`;
  }

  function gapText(ms) {
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return seconds + ' 秒';
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? minutes + ' 分 ' + (seconds % 60) + ' 秒' : Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分';
  }
  /** 时间标签：优先拍摄时间，没有就写服务器接收时间。 */
  function timeLabel(evidence) {
    const at = evidence.capturedAt || evidence.receivedAt;
    if (!at) return '';
    const text = new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\//g, '-');
    return (evidence.capturedAt ? '拍摄 ' : '接收 ') + text + (evidence.capturedAt && evidence.capturedAtSource ? '（' + (capturedSourceText[evidence.capturedAtSource] || evidence.capturedAtSource) + '）' : '');
  }
  /** 前后图间隔说明：两张都有时间才显示。 */
  function beforeAfterGap(evidences) {
    const list = Array.isArray(evidences) ? evidences : [];
    // 同一角色取最后接收的一张（补拍的后图替换旧的）
    const pick = (role) => list.filter(item => item.evidenceRole === role).sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime()).map(item => new Date(item.capturedAt || item.receivedAt).getTime()).filter(Number.isFinite).pop();
    const before = pick('BEFORE'), after = pick('AFTER');
    return before && after ? '前后图相隔 ' + gapText(after - before) + (after - before < 20000 ? '（过于接近）' : '') : '';
  }
  function sourceLabel(sourceState) { return sourceText[sourceState] || sourceState || ''; }
  /** 证据缩略图：预览是带水印的私有图，仅订单参与方能读。 */
  function thumb(evidence, esc, roleLabel) {
    const src = `/api/evidences/${encodeURIComponent(evidence.id)}/preview`;
    return `<a href="${src}" target="_blank" rel="noreferrer" class="inline-flex flex-col items-center mr-2 mt-1"><img src="${src}" alt="${esc(roleLabel || '证据照片')}" loading="lazy" class="w-16 h-16 object-cover rounded-md border border-[#9A8578]/40 bg-[#F1E6D9]"><span class="text-[15px] text-[#9A8578] max-w-[92px] text-center leading-tight">${esc(sourceLabel(evidence.sourceState))}${evidence.duplicateFlag ? ' · 重复文件' : ''}<br>${esc(timeLabel(evidence))}</span></a>`;
  }
  /** 选展示哪条核验：按版本号取最新；最新一条只是“等待提交”（Agent 的占位记录）而前面有更具体的结论时，展示更具体的那条。 */
  function latest(list) {
    const sorted = (Array.isArray(list) ? list : []).slice().sort((a, b) => (b.version || 0) - (a.version || 0));
    return sorted.find(item => item.fulfillmentState !== 'SELF_REPORTED') || sorted[0];
  }
  return { findingView, findings, html, latest, sourceLabel, thumb, stateText, timeLabel, beforeAfterGap, gapText };
});
