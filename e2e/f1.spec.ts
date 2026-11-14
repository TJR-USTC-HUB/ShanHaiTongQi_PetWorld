import { test, expect } from "@playwright/test";

test("建档后编辑档案、设置公开，未登录可看到公开白名单并能撤回", async ({ page }) => {
  const name = `F1-${Date.now()}`;
  await page.goto("/login");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByLabel("它的名字").fill(name);
  await page.getByLabel("它是什么动物").fill("猫");
  await page.getByRole("button", { name: "完成建档" }).click();
  await expect(page).toHaveURL(/\/pet\//);
  const petId = new URL(page.url()).pathname.split("/").pop();
  if (!petId) throw new Error("missing pet id");

  await page.goto(`/pet/${petId}/profile`);
  await expect(page.getByRole("heading", { name: "宠物档案" })).toBeVisible();
  await page.getByRole("textbox", { name: "公开简介" }).fill("这是公开简介");
  await page.getByRole("textbox", { name: "性格" }).fill("亲人但慢热");
  await page.getByRole("textbox", { name: "饮食" }).fill("早晚各一次");
  await page.getByRole("textbox", { name: "照护须知" }).fill("进门后先安静适应");
  await page.getByLabel("开启公开链接").check();
  await page.getByRole("checkbox", { name: "公开简介" }).check();
  await page.getByRole("checkbox", { name: "公开性格" }).check();
  await page.getByRole("checkbox", { name: "公开饮食" }).check();
  await page.getByRole("checkbox", { name: "公开照护须知" }).check();
  await page.getByRole("button", { name: "保存档案" }).click();
  await expect(page.getByText("保存成功")).toBeVisible();

  const privateResponse = await page.request.get(`/api/pets/${petId}`);
  expect(privateResponse.ok()).toBeTruthy();
  const privateBody = await privateResponse.json();
  const slug = privateBody.data.pet.slug as string;
  await page.request.post("/api/auth/logout");
  await page.goto(`/p/${slug}`);
  await expect(page.getByRole("heading", { name: `${name} 的生活空间` })).toBeVisible();
  await expect(page.getByText("这是公开简介")).toBeVisible();
  await expect(page.getByText("亲人但慢热")).toBeVisible();
  await expect(page.getByText("早晚各一次")).toBeVisible();
  await expect(page.getByText("进门后先安静适应")).toBeVisible();

  await page.goto("/login");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  await page.goto(`/pet/${petId}/profile`);
  await expect(page.getByRole("checkbox", { name: "开启公开链接" })).toBeChecked();
  await page.getByRole("checkbox", { name: "开启公开链接" }).uncheck();
  await page.getByRole("button", { name: "保存档案" }).click();
  await expect(page.getByText("保存成功")).toBeVisible();
  await page.request.post("/api/auth/logout");
  await page.goto(`/p/${slug}`);
  await expect(page.getByText("这只宠物暂未公开")).toBeVisible();
  await expect(page.getByText("这是公开简介")).not.toBeVisible();
});

test("切换宠物后档案请求使用当前 petId", async ({ page }) => {
  async function createPet(name: string) {
    await page.goto("/onboarding");
    await page.getByLabel("它的名字").fill(name);
    await page.getByLabel("它是什么动物").fill("猫");
    await page.getByRole("button", { name: "完成建档" }).click();
    await expect(page).toHaveURL(/\/pet\//);
    return new URL(page.url()).pathname.split("/").pop() as string;
  }

  await page.goto("/login");
  await page.getByRole("button", { name: "进入 A", exact: true }).click();
  const firstName = `F1-第一只-${Date.now()}`;
  const firstId = await createPet(firstName);
  const secondId = await createPet(`F1-第二只-${Date.now()}`);
  await page.goto(`/pet/${secondId}/profile`);
  await page.getByRole("textbox", { name: "性格" }).fill("只属于第二只");
  await page.getByRole("button", { name: "保存档案" }).click();
  await expect(page.getByText("保存成功")).toBeVisible();
  await page.goto(`/pet/${firstId}`);
  await expect(page.getByRole("heading", { name: firstName })).toBeVisible();
  await page.getByLabel("当前宠物").selectOption(secondId);
  await expect(page).toHaveURL(new RegExp(`/pet/${secondId}$`));
  await expect(page.getByRole("heading", { name: new RegExp("F1-第二只") })).toBeVisible();
  await page.goto(`/pet/${firstId}/profile`);
  await expect(page.getByRole("textbox", { name: "性格" })).not.toHaveValue("只属于第二只");
});
