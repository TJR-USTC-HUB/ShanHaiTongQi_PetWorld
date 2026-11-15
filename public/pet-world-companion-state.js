/* Read-only companion presentation. Server records remain the source of truth. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PetWorldCompanionState = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const states = Object.freeze({
    idle: { file: '01-idle', label: '安静陪伴', text: '需要帮忙，点我就好～', prop: '眠' },
    note: { file: '02-note', label: '整理需求', text: '把这次照护需求告诉我吧', prop: '笺' },
    flag: { file: '03-flag', label: '约定待确认', text: '约定整理好了，等你确认', prop: '旗' },
    waiting: { file: '04-waiting', label: '等待接单', text: '正在等宠托师接单…', prop: '候' },
    arrival: { file: '05-arrival', label: '签到已记录', text: '签到记录已收到', prop: '✦' },
    uploaded: { file: '06-uploaded', label: '照片已存档', text: '照片已存档，是否符合要求请看核验记录', prop: '♥' },
    issue: { file: '07-issue', label: '有待处理事项', text: '有一项照护记录需要核对', prop: '!' },
    report: { file: '08-report', label: '报告已整理', text: '本单记录整理好了，来看看吧', prop: '章' },
    pat: { file: '09-pat', label: '摸头互动', text: '再摸摸嘛～', prop: '♥' },
    diary: { file: '10-diary', label: '翻开记录', text: '翻翻本单的小本本～', prop: '册' },
  });
  const labels = {
    REQUEST_CONFIRMED: '主人确认需求', CONTRACT_DRAFTED: '照护方案草案已生成',
    CONTRACT_OWNER_CONFIRMED: '主人确认报价与方案', CONTRACT_PROVIDER_CONFIRMED: '宠托师确认接单',
    PROVIDER_SELECTED: '主人选择宠托师', PROVIDER_DEPARTED: '宠托师已出发', CHECKIN_SUBMITTED: '签到记录已收到',
    CHECKOUT_SUBMITTED: '签退记录已收到', EVIDENCE_SUBMITTED: '证据已上传', EVIDENCE_WITHDRAWN: '证据已撤回',
    TASK_SUBMITTED: '任务记录已提交', TASK_VERIFIED: '任务核验已记录', OWNER_CONFIRMED_TASK: '主人确认任务',
    ISSUE_OPENED: '待处理工单已创建', ISSUE_RESOLVED: '工单已处理',
    REPORT_DRAFTED: '服务报告草案已生成', REPORT_ACCEPTED: '主人已验收',
    AGENT_ISSUE_OPENED: '照护助手创建工单', AGENT_NOTIFICATION_SENT: '照护助手已发送提醒',
    AGENT_CHECK_FINDING_RECORDED: '照护助手已记录核验结果', AGENT_REPORT_DRAFT_WRITTEN: '照护助手已整理报告草案',
    SERVICE_ADDRESS_SELECTED: '主人选择服务地址', CONTRACT_DETAILS_UPDATED: '照护资料已更新',
  };
  const list = value => Array.isArray(value) ? value : [];
  const result = (state, text) => ({ state, ...states[state], text: text || states[state].text });
  function derive({ order, page, loading, error } = {}) {
    if (loading) return result('idle', '正在读取照护记录…');
    if (error) return result('idle', '部分资料暂时未能读取，请重试。');
    if (page === 'publish') return result('note');
    if (page === 'archive') return result('diary', '翻翻已保存的宠物档案吧');
    if (!order) return result('idle');
    if (order.status === 'CANCELLED') return result('idle', '这笔订单已取消，有新需要再告诉我');
    const visits = list(order.visitsV13);
    const tasks = visits.flatMap(visit => list(visit.tasks));
    const needsHelp = tasks.find(task => list(task.issues).some(issue => issue.status !== 'RESOLVED') ||
      ['INSUFFICIENT', 'INCONSISTENT', 'HUMAN_REVIEW'].includes(task.fulfillmentState));
    if (needsHelp) {
      const issue = list(needsHelp.issues).find(item => item.status !== 'RESOLVED');
      if (issue?.status === 'HUMAN_REVIEW' || needsHelp.fulfillmentState === 'HUMAN_REVIEW') return result('issue', '有一项记录正在等人工复核');
      const roles = { BEFORE: '操作前照片', AFTER: '操作后照片', SINGLE: '任务照片', TEXT: '文字记录' };
      const missing = list(needsHelp.requiredEvidence).filter(role => !list(needsHelp.evidences).some(item => item.evidenceRole === role));
      return result('issue', missing.length ? `还需补充：${missing.map(role => roles[role] || '任务证据').join('、')}` : '有一项记录需要核对，看看任务里的说明吧');
    }
    const visit = visits.filter(item => item.checkinAt).at(-1);
    if (visit && visit.checkinState !== 'LOCATION_PLAUSIBLE') return result('issue', '签到已记录，位置还需要核对');
    if (list(order.reportsV13).length) return result('report');
    if (tasks.some(task => list(task.evidences).length)) return result('uploaded');
    if (visit) return result('arrival', '已签到，在约定区域附近啦');
    if (order.contractReview?.current && !order.contractReview.ownerConfirmed) return result('flag');
    if (order.status === 'PROVIDER_PENDING') return result('waiting');
    if (order.status === 'CONFIRMED') return result('waiting', '双方已确认，等待按约定时间上门');
    if (order.status === 'NEEDS_INFO') return result('note', '还有资料待补充，看看方案里的提示吧');
    return result('idle', '照护进度以本单记录为准');
  }
  function records(order) {
    return list(order?.eventsV13).map(event => ({
      id: event.id, title: labels[event.eventType] || (String(event.eventType).startsWith('ORDER_STATUS_') ? '订单进度已更新' : '照护记录已更新'),
      createdAt: event.createdAt,
    })).reverse(); // Never render raw event payloads (addresses, model input or internal fields).
  }
  return Object.freeze({ states, derive, records });
});
