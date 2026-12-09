import { test, expect } from "@playwright/test";
import { loginDemoViaForm } from "./support/demo-login";

test("宠物档案白名单通过 API 生效，旧页面重定向", async ({ page }) => {
  await page.goto("/login");
  await loginDemoViaForm(page, "A", { goto: false });
  await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  const created = await page.request.post("/api/pets", { data: { name: `F1-${Date.now()}`, species: "猫", profile: { personality: "亲人但慢热", secretNote: "私有" } } });
  expect(created.ok()).toBeTruthy();
  const pet = (await created.json()).data.pet as { id: string; slug: string; name: string };
  const updated = await page.request.patch(`/api/pets/${pet.id}/profile`, { data: { bio: "公开简介", personality: "亲人但慢热", publicPrefs: { isPublic: true, showBio: true, showPersonality: true } } });
  expect(updated.ok()).toBeTruthy();
  const publicResponse = await page.request.get(`/api/public-pets/${pet.slug}`);
  expect(publicResponse.ok()).toBeTruthy();
  const body = (await publicResponse.json()).data.pet as Record<string, unknown>;
  expect(body.name).toBe(pet.name);
  expect(body).not.toHaveProperty("profile");
  expect(body).not.toHaveProperty("secretNote");
  await page.goto(`/pet/${pet.id}/profile`);
  await expect(page).toHaveURL(/\/mobile\/archive$/);
  await page.goto(`/p/${pet.slug}`);
  await expect(page).toHaveURL(/\/mobile\/(?:home|publish)(?:\?.*)?$/);
});

test("跨宠物权限由服务端拒绝", async ({ page }) => {
  await page.goto("/login");
  await loginDemoViaForm(page, "A", { goto: false });
  await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  const first = (await (await page.request.post("/api/pets", { data: { name: `F1-a-${Date.now()}`, species: "猫" } })).json()).data.pet as { id: string };
  await page.request.post("/api/auth/demo", { data: { demoKey: "B" } });
  const response = await page.request.get(`/api/pets/${first.id}/profile`);
  expect(response.status()).toBe(403);
});
