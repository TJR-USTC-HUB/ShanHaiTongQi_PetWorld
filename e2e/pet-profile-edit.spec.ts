import { expect, test } from "@playwright/test";

type PetResponse = { data: { pet: { id: string; profile: Record<string, unknown> } } };

test("档案手动保存与小栖修改草稿都须由主人确认", async ({ page }) => {
  const login = await page.request.post("/api/auth/demo", { data: { demoKey: "A" } });
  expect(login.ok()).toBe(true);

  const created = await page.request.post("/api/pets", {
    data: { name: `端测档案${Date.now().toString(36)}`, species: "猫", profile: { personality: "亲人" } },
  });
  expect(created.status()).toBe(201);
  const petId = ((await created.json()) as PetResponse).data.pet.id;
  const readPet = async () => {
    const response = await page.request.get(`/api/pets/${encodeURIComponent(petId)}`);
    expect(response.ok()).toBe(true);
    return ((await response.json()) as PetResponse).data.pet;
  };

  await page.goto("/mobile");
  await page.getByRole("button", { name: "档案" }).click();
  await page.locator("[data-pet-picker-toggle]").click();
  await page.locator(`[data-pet-option="${petId}"]`).click();
  await page.getByRole("button", { name: "手动修改" }).click();
  const manual = page.locator('form[onsubmit="ownerSavePet(event)"]');
  await manual.locator('[name="diet"]').fill("早晚各 40 克");
  await manual.locator('[name="careNotes"]').fill("进门后先安静适应");
  await manual.getByRole("button", { name: "保存档案" }).click();
  await expect.poll(async () => (await readPet()).profile.diet).toBe("早晚各 40 克");
  expect((await readPet()).profile.careNotes).toBe("进门后先安静适应");

  await page.getByRole("button", { name: "请小栖整理" }).click();
  await page.getByRole("textbox", { name: "告诉小栖档案怎么改" }).fill("性格改为怕生；禁忌改为不要强行抱起。");
  await page.getByRole("button", { name: "生成待确认修改" }).click();
  await expect(page.locator("#main-content")).toContainText("请核对修改草稿 · 规则整理");
  await expect(page.locator("#main-content")).toContainText("不要强行抱起");
  expect((await readPet()).profile.personality).toBe("亲人");
  expect((await readPet()).profile.taboos).toBe("");

  await expect(page.getByRole("button", { name: "确认更新这只宠物" })).toBeEnabled();
  await page.getByRole("button", { name: "确认更新这只宠物" }).click();
  await expect.poll(async () => (await readPet()).profile.personality).toBe("怕生");
  expect((await readPet()).profile.taboos).toBe("不要强行抱起");
});
