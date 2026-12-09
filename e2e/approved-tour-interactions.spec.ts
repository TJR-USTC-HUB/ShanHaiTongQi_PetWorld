import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

const viewport = { width: 390, height: 844 };
const tinyViewport = { width: 367, height: 724 };

type Rect = { x: number; y: number; width: number; height: number };

const boxOf = async (locator: import("@playwright/test").Locator): Promise<Rect> => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("目标元素未渲染出盒模型");
  return { x: box.x, y: box.y, width: box.width, height: box.height };
};

async function seedOwnerWithNainiu(page: import("@playwright/test").Page) {
  const suffix = randomUUID().slice(0, 8);
  await page.goto("/login");
  await loginDemoViaForm(page, "A", { goto: false });
  await expect(page).toHaveURL(/\/mobile/);
  const create = await page.request.post("/api/pets", {
    data: { name: `奶牛-${suffix}`, species: "猫", birthApprox: "2022", profile: { breed: "银渐层" } },
  });
  expect(create.ok(), `创建宠物失败 ${create.status()}`).toBe(true);
  const pet = (await create.json()).data.pet as { id: string; name: string };
  return pet;
}

async function openHome(page: import("@playwright/test").Page) {
  await page.goto("/mobile/home");
  await expect(page.locator("#sh-tour-card")).toBeVisible();
}

test("引导卡片：目标高亮双环动画与真实点击路由守卫", async ({ page }) => {
  await page.setViewportSize(tinyViewport);
  await seedOwnerWithNainiu(page);

  // Restart the tour from a page that exposes the reopen pill so the initial state is active.
  await page.evaluate(() => (window as unknown as { ShanHaiOnboardingTour?: { restart(): void } }).ShanHaiOnboardingTour?.restart());
  await openHome(page);

  // Ring exposes two spans and is pointer-events:none at the root.
  const ring = page.locator("#sh-tour-ring");
  await expect(ring).toBeVisible();
  await expect(ring.locator(".sh-tour-ring-inner")).toHaveCount(1);
  await expect(ring.locator(".sh-tour-ring-outer")).toHaveCount(1);
  const ringCss = await ring.evaluate((el) => {
    const style = getComputedStyle(el);
    return { pointerEvents: style.pointerEvents, position: style.position };
  });
  expect(ringCss.pointerEvents).toBe("none");
  expect(ringCss.position).toBe("fixed");

  // The highlighted target is marked with the shared class and is a real element.
  const highlighted = page.locator(".sh-tour-highlight").first();
  await expect(highlighted).toBeVisible();

  // Two immediate Continue clicks must dispatch the target action only once.
  await highlighted.evaluate((el) => {
    document.documentElement.dataset.tourTargetClicks = "0";
    el.addEventListener("click", () => {
      const count = Number(document.documentElement.dataset.tourTargetClicks || "0");
      document.documentElement.dataset.tourTargetClicks = String(count + 1);
    });
  });
  await page.locator("[data-tour-next]").evaluate((el) => {
    (el as HTMLButtonElement).click();
    (el as HTMLButtonElement).click();
  });
  await expect(page).toHaveURL(/\/mobile\/archive/);
  expect(await page.locator("html").getAttribute("data-tour-target-clicks")).toBe("1");
  await expect(page.locator("#sh-tour-card")).toContainText("第 2/6 步");
  await page.waitForTimeout(1300);
  await page.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(page).toHaveURL(/\/mobile\/home/);
  await expect(page.locator("#sh-tour-card")).toBeVisible();

  await page.screenshot({ path: "experiments/approved-tour-390.png" });
});

test("浮控与伙伴：可拖动教程浮标、关闭气泡/隐藏伙伴后均可恢复", async ({ page }) => {
  await page.setViewportSize(viewport);
  await seedOwnerWithNainiu(page);
  await page.goto("/mobile/home");

  // Skip onboarding so the reopen pill renders data-float-draggable.
  await page.evaluate(() => (window as unknown as { ShanHaiOnboardingTour?: { skip(): void } }).ShanHaiOnboardingTour?.skip());
  const pill = page.locator('#sh-tour-reopen[data-float-key="onboarding"]');
  await expect(pill).toBeVisible();

  // Drag pill with virtual mouse inside the app bounds.
  const pillBox = await boxOf(pill);
  const fromX = pillBox.x + pillBox.width / 2;
  const fromY = pillBox.y + pillBox.height / 2;
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX - 60, fromY - 120, { steps: 10 });
  await page.mouse.up();
  const draggedBox = await boxOf(pill);
  const frame = page.locator("#app-frame");
  const frameBox = (await frame.boundingBox()) || { x: 0, y: 0, width: viewport.width, height: viewport.height };
  expect(draggedBox.x).toBeGreaterThanOrEqual(frameBox.x - 1);
  expect(draggedBox.x + draggedBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width + 1);
  expect(draggedBox.y).toBeGreaterThanOrEqual(frameBox.y - 1);
  expect(draggedBox.y + draggedBox.height).toBeLessThanOrEqual(frameBox.y + frameBox.height + 1);

  // Resize stays inside the app bounds too.
  await page.setViewportSize({ width: 360, height: 640 });
  await page.waitForTimeout(200);
  const resizedBox = await boxOf(pill);
  const resizedFrame = (await frame.boundingBox()) || { x: 0, y: 0, width: 360, height: 640 };
  expect(resizedBox.x).toBeGreaterThanOrEqual(resizedFrame.x - 1);
  expect(resizedBox.x + resizedBox.width).toBeLessThanOrEqual(resizedFrame.x + resizedFrame.width + 1);

  // Companion bubble close only collapses the bubble; the mascot avatar stays visible.
  await page.setViewportSize(viewport);
  await page.waitForTimeout(200);
  const bubble = page.locator("#pet-bubble");
  const closeBubble = bubble.getByTestId("companion-bubble-close");
  const avatar = page.locator("#pet-avatar-btn");
  await expect(avatar).toBeVisible();
  if (await bubble.isVisible()) {
    await closeBubble.click();
    await expect(bubble).toBeHidden();
  }
  await expect(avatar).toBeVisible();

  // Mascot hide fully hides the dock and surfaces the restore entrance.
  await page.evaluate(() => (window as unknown as { hideCompanionDock?: () => void }).hideCompanionDock?.());
  await expect(avatar).toBeHidden();
  const restore = page.getByTestId("companion-restore");
  await expect(restore).toBeVisible();

  // Restore brings back the dock and re-shows the avatar.
  await restore.click();
  await expect(avatar).toBeVisible();

  // Drag the avatar, reload and confirm the scoped position persists per account.
  const avatarBox = await boxOf(avatar);
  const ax = avatarBox.x + avatarBox.width / 2;
  const ay = avatarBox.y + avatarBox.height / 2;
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  await page.mouse.move(ax - 80, ay - 140, { steps: 12 });
  await page.mouse.up();
  const dragResult = await boxOf(avatar);
  await page.reload();
  await page.waitForFunction(() => {
    const owner = (window as unknown as { petWorldOwner?: { loading: boolean; user?: { id?: string } } }).petWorldOwner;
    return owner?.user?.id && !owner.loading;
  });
  await expect(page.locator("#pet-companion-dock")).toBeVisible();
  const afterReload = await boxOf(avatar);
  expect(Math.abs(afterReload.x - dragResult.x)).toBeLessThanOrEqual(4);
  expect(Math.abs(afterReload.y - dragResult.y)).toBeLessThanOrEqual(4);
  const scopedKey = await page.evaluate(() => {
    const owner = (window as unknown as { petWorldOwner?: { user?: { id?: string } } }).petWorldOwner;
    const uid = owner?.user?.id;
    return Object.keys(localStorage).find((k) => k.startsWith("pw_companion_pos_v5") && (!uid || k.includes(uid)));
  });
  expect(scopedKey, "应存在按账号隔离的位置键").toBeTruthy();
});
