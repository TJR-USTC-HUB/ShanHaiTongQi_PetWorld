import { test, expect } from "@playwright/test";

/** 名字不是必填项：没取名也能确认宠物卡，自动按“毛色+种类”称呼，重名加序号。 */
test("宠物没取名也能确认，自动命名", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`137${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    await page.goto("/pet-world.html");
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.locator("#chat-input").fill("我有一只狗，黑色的，怕生。");
    await page.getByRole("button", { name: "发送" }).click();
    const trigger = page.getByTestId("pet-draft-trigger");
    await expect(trigger).toHaveCount(1, { timeout: 60_000 });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "宠物档案草稿详情" });
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText("还缺：名字");
    const confirm = dialog.getByRole("button", { name: "确认并保存这只宠物" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByTestId("pet-draft-trigger")).toHaveCount(0, { timeout: 30_000 });
    const pets = (await (await page.request.get("/api/pets")).json()).data.pets as Array<{ name: string; species: string }>;
    expect(pets).toHaveLength(1);
    expect(pets[0].species).toBe("狗");
    // 抽到毛色就叫“黑色狗”，没抽到就叫“狗宝宝”（规则模式下可能没抽到毛色）
    expect(["黑色狗", "狗宝宝"]).toContain(pets[0].name);
  } finally {
    await context.close();
  }
});

test("没写名字的两只狗：各自的毛色、性格都记进各自的草稿", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await page.getByLabel("手机号", { exact: true }).fill(`132${String(Date.now()).slice(-8)}`);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login(\?|$)/);
    const cid = (await (await page.request.post("/api/conversations", { data: {} })).json()).data.conversation.conversationId as string;
    const stream = await (await page.request.post(`/api/conversations/${cid}/messages/stream`, { data: { messageId: "u1", message: "我有两只狗：黑白斑点狗，亲人。黑狗怕生" } })).text();
    // 两只狗都没名字：追问要说清楚现在问的是哪一只
    const done = JSON.parse(stream.split("\n\n").find((part) => part.includes('"type":"done"'))!.slice(6)) as { response: { text: string; quickReplies?: { subject?: string } } };
    expect(done.response.text).toContain("黑白斑点狗：");
    expect(done.response.quickReplies?.subject).toBe("黑白斑点狗");
    const drafts = (await (await page.request.get(`/api/conversations/${cid}`)).json()).data.conversation.petDrafts as Array<{ fields: { personality?: string; color?: string } }>;
    expect(drafts).toHaveLength(2);
    expect(drafts.map((draft) => draft.fields.personality)).toEqual(["亲人", "怕生"]);
    expect(drafts[0].fields.color).toContain("斑点");
  } finally {
    await context.close();
  }
});
