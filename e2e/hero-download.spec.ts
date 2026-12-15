import { expect, test } from "@playwright/test";

for (const width of [390,1280]) {
  test(`hero downloads only the selected clip at ${width}px`, async ({page})=>{
    await page.setViewportSize({width,height:844});
    const clips = new Set<string>();
    await page.route(/\.(mp4|webm)$/, route=>{
      clips.add(new URL(route.request().url()).pathname);
      return route.fulfill({status:204});
    });
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    await page.route("**/api/site?page=heroes",async route=>{
      await gate;
      await route.fulfill({json:{pages:{home:{mp4:"/desktop.mp4",mobileMp4:"/mobile.mp4",poster:"/videos/hero/poster-a.jpg"}}}});
    });
    const lookup=page.waitForRequest("**/api/site?page=heroes");
    await page.goto("/",{waitUntil:"domcontentloaded"});
    await lookup;
    await expect(page.locator("video[poster]").first()).toBeVisible();
    expect([...clips]).toEqual([]);
    release();
    await expect.poll(()=>[...clips]).toEqual([width===390?"/mobile.mp4":"/desktop.mp4"]);
  });
}
test("failed hero lookup restores a bundled loop",async({page})=>{
  await page.route("**/api/site?page=heroes",route=>route.abort());
  await page.goto("/");
  await expect(page.locator('video source[src*="hero-a"]').first()).toBeAttached();
});
test("reduced motion does not start the hero video",async({page})=>{
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route("**/api/site?page=heroes",route=>route.fulfill({json:{pages:{}}}));
  const lookup=page.waitForResponse("**/api/site?page=heroes");
  await page.goto("/");
  await lookup;
  await expect(page.locator("video source")).toHaveCount(0);
});
