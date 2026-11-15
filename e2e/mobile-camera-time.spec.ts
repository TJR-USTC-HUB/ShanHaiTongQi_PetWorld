import { test, expect } from "@playwright/test";
import { createAcceptedOrder, newPhones } from "./support/mobile-order";
import { photoWithTime } from "./support/exif";

/** 水印相机/系统相机拍照：读拍摄时间、加时间水印；前后图必须是不同时间拍的。 */
test("手机端系统相机拍照：显示拍摄时间，前后图太接近要求重拍，间隔够了通过", async ({ browser }) => {
  test.setTimeout(150_000);
  const { ownerContext, sitterContext, owner, sitter } = await newPhones(browser);
  try {
    const order = await createAcceptedOrder(owner, sitter, "拍摄时间猫");
    expect((await sitter.request.post("/api/auth/view-mode", { data: { mode: "sitter" } })).ok()).toBe(true);
    await sitter.goto("/pet-world.html");
    await expect(sitter.locator("#role-pill")).toHaveText("宠托师");
    await sitter.evaluate(() => (window as unknown as { navigateTo: (page: string) => void }).navigateTo("line"));
    const main = sitter.locator("#main-content");
    await expect(main).toContainText("任务线", { timeout: 30_000 });
    await sitter.getByRole("button", { name: "演示定位：我出发了" }).click();
    await sitter.getByRole("button", { name: "演示定位：到达签到" }).click();
    await expect(main).toContainText("演示定位", { timeout: 30_000 });

    const water = order.tasks.find((task) => task.code === "WATER")!;
    await sitter.locator(`[data-task-open="${water.id}"]`).click();
    const detail = sitter.locator("#sitter-task-dialog");
    await expect(detail).toBeVisible();
    const base = Date.now(); // 用同一个基准时刻，前后图的间隔才精确可控
    const shoot = async (role: "BEFORE" | "AFTER", secondsAgo: number, color: { r: number; g: number; b: number }) => {
      const input = sitter.locator(`input[type="file"][onchange*="cameraFile('${water.id}','${role}'"]`);
      await input.setInputFiles({ name: `${role}.jpg`, mimeType: "image/jpeg", buffer: await photoWithTime(new Date(base - secondsAgo * 1000), color) });
    };

    // 前图 2 分钟前，后图只隔 10 秒：太接近
    await shoot("BEFORE", 120, { r: 200, g: 120, b: 60 });
    await expect(detail.locator('img[alt]:not([alt=""])')).toHaveCount(1, { timeout: 60_000 });
    await shoot("AFTER", 110, { r: 60, g: 120, b: 200 });
    await expect(detail.locator('img[alt]:not([alt=""])')).toHaveCount(2, { timeout: 60_000 });
    await expect(detail).toContainText("前后图相隔 10 秒（过于接近）");
    await expect(detail).toContainText("拍摄时间过于接近");
    await expect(detail).toContainText("证据不足");
    // 每张照片都标注来源和拍摄时间
    await expect(detail).toContainText("系统相机/水印相机");
    await expect(detail).toContainText("（照片 EXIF）");

    // 重新拍摄后图（刚拍）：前后图相隔足够，通过
    await shoot("AFTER", 2, { r: 30, g: 200, b: 90 });
    await expect(detail.locator('img[alt]:not([alt=""])')).toHaveCount(3, { timeout: 60_000 });
    await expect(detail).toContainText(/前后图是不同时间拍摄的：相隔 1 分 \d+ 秒/);
    await expect(detail.getByTestId("photo-gap").first()).toContainText(/前后图相隔 1 分/);
  } finally {
    await ownerContext.close();
    await sitterContext.close();
  }
});
