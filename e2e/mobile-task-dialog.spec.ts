import { expect, test, type Page } from "@playwright/test";

async function setup(page: Page, withEvidence = false) {
  const instruction = "按主人约定投喂指定猫粮 40 克。怕生时不强行抱起，保持安静，拍摄操作前后的证据。".repeat(4);
  const tasks = [
    { id: "feed", code: "FEED", title: "定量喂食与安静观察，不强行接触怕生的小猫", instruction, status: "PENDING", fulfillmentState: "SELF_REPORTED", requiredEvidence: ["BEFORE", "AFTER"], evidences: withEvidence ? [{ id: "before", evidenceRole: "BEFORE" }, { id: "after", evidenceRole: "AFTER" }] : [], issues: [], verifications: [], verificationQuestions: [{ id: "coat", prompt: "现场看到的毛色？" }], submission: {} as Record<string, unknown> },
    { id: "water", code: "WATER", title: "清洁并换水", instruction: "清洗水碗，换上干净饮水。", status: "PENDING", fulfillmentState: "SELF_REPORTED", requiredEvidence: [], evidences: [], issues: [], verifications: [], verificationQuestions: [{ id: "coat", prompt: "第二只宠物的毛色？" }], submission: {} as Record<string, unknown> },
    { id: "observe", code: "OBSERVE", title: "观察记录", instruction: "如实记录看到的状态。", status: "PENDING", fulfillmentState: "SELF_REPORTED", requiredEvidence: [], evidences: [], issues: [], verifications: [], verificationQuestions: [], submission: {} as Record<string, unknown> },
  ];
  const order = { id: "dialog-order", status: "IN_PROGRESS", providerId: "provider", pet: { id: "pet", name: "奶糖", species: "猫" }, visitsV13: [{ id: "visit", checkinState: "LOCATION_PLAUSIBLE", tasks }], eventsV13: [], reportsV13: [], contractReview: null };
  const submissions: unknown[] = []; let failNext = false;
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ data, ...(status >= 400 ? { error: { message: "提交暂时失败，请重试" } } : {}) }) });
    if (path === "/api/auth/me") return json({ user: { id: "sitter-test", displayName: "测试宠托师" } });
    if (path === "/api/auth/view-mode") return json({ mode: "sitter" });
    if (path === "/api/sitter/overview") return json({ user: { displayName: "测试宠托师" }, profile: { status: "approved", isListed: true, districts: ["海淀区"] }, orders: [order], recommended: [], features: { demoUpload: true } });
    if (/\/api\/evidences\/[^/]+\/preview$/.test(path)) return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    if (path === "/api/orders/dialog-order") return json({ order });
    if (path === "/api/orders") return json({ orders: [], pagination: { pageCount: 1 } });
    if (path === "/api/pets") return json({ pets: [] });
    if (path === "/api/conversations") return json({ conversation: null, messages: [] });
    if (path === "/api/tasks/feed/submission") {
      const data = route.request().postDataJSON(); submissions.push(data);
      if (failNext) { failNext = false; return json(null, 503); }
      tasks[0].submission = data; tasks[0].status = "SUBMITTED"; tasks[0].fulfillmentState = "EVIDENCE_SUPPORTED";
      return json({ verification: { fulfillmentState: "EVIDENCE_SUPPORTED" } });
    }
    return json(null);
  });
  await page.goto("/pet-world.html");
  await expect(page.locator("#role-pill")).toHaveText("宠托师");
  await page.getByRole("button", { name: "任务线", exact: true }).click();
  await expect(page.locator("[data-task-open]")).toHaveCount(3);
  return { instruction, errors, submissions, failSubmission() { failNext = true; } };
}

test("任务详情：卡片等高，长内容在弹窗展开，返回保留输入和列表位置", async ({ page }) => {
  const f = await setup(page);
  const heights = await page.locator(".sitter-task-summary").evaluateAll(elements => elements.map(el => el.getBoundingClientRect().height));
  for (const height of heights) expect(height).toBeCloseTo(128, 2);
  await page.screenshot({ path: "experiments/sitter-task-cards-390.png" });
  await page.locator('[data-task-open="feed"]').click();
  const dialog = page.locator("#sitter-task-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".sitter-task-full-instruction")).toHaveText(f.instruction);
  await dialog.locator("#sitter-amount-feed").fill("43");
  await dialog.locator('[data-question-id="coat"]').fill("白色");
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  const top = await page.locator("#main-content").evaluate(el => el.scrollTop);
  await page.locator('[data-task-open="feed"]').click();
  await expect(dialog.locator("#sitter-amount-feed")).toHaveValue("43");
  await expect(dialog.locator('[data-question-id="coat"]')).toHaveValue("白色");
  await page.keyboard.press("Escape");
  expect(await page.locator("#main-content").evaluate(el => el.scrollTop)).toBe(top);
  await page.locator('[data-task-open="water"]').click();
  await expect(dialog.locator('[data-question-id="coat"]')).toHaveValue("");
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  await page.locator('[data-task-open="feed"]').click();
  await page.screenshot({ path: "experiments/sitter-task-dialog-390.png", animations: "disabled" });
  await page.setViewportSize({ width: 320, height: 680 });
  const rect = await dialog.boundingBox();
  expect(rect!.x).toBeGreaterThanOrEqual(0); expect(rect!.x + rect!.width).toBeLessThanOrEqual(320);
  expect(rect!.height).toBeLessThan(680);
  expect(f.errors).toEqual([]); expect(f.submissions).toEqual([]);
});

test("任务详情：失败保留输入，提交成功同步卡片状态且不自动关闭", async ({ page }) => {
  const f = await setup(page, true); f.failSubmission();
  await page.locator('[data-task-open="feed"]').click();
  const dialog = page.locator("#sitter-task-dialog");
  await dialog.locator("#sitter-amount-feed").fill("40");
  await dialog.locator('[data-question-id="coat"]').fill("白色");
  await dialog.getByRole("button", { name: "提交任务记录", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("提交暂时失败");
  await expect(dialog.locator("#sitter-amount-feed")).toHaveValue("40");
  await dialog.getByRole("button", { name: "提交任务记录", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "已提交", exact: true })).toBeDisabled();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-question-id="coat"]')).toHaveValue("白色");
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  await expect(page.locator('[data-task-open="feed"]')).toContainText("证据与任务要求相符");
  expect(f.submissions).toHaveLength(2);
  expect(f.submissions[1]).toMatchObject({ amountG: 40, answers: { coat: "白色" } });
  expect(f.errors).toEqual([]);
});

test("任务详情：站内相机在弹窗内打开，关闭详情释放摄像头", async ({ page }) => {
  const f = await setup(page);
  await page.locator('[data-task-open="feed"]').click();
  const dialog = page.locator("#sitter-task-dialog");
  await dialog.getByRole("button", { name: "打开站内相机" }).first().click();
  const video = dialog.locator("video");
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).readyState)).toBeGreaterThan(1);
  const track = await video.evaluateHandle(el => ((el as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]);
  await page.getByRole("button", { name: "关闭任务详情" }).click();
  expect(await track.evaluate(item => item.readyState)).toBe("ended");
  await expect(dialog).toBeHidden(); expect(f.errors).toEqual([]);
});
