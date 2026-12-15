import { test, expect } from "@playwright/test";

for (const width of [390,1280]) {
  test(`email enquiry retry and pending receipt at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:844});
    const keys: string[] = [];
    await page.route("**/api/booking-enquiry", async route => {
      const req = route.request();
      expect(req.postDataJSON().email).toBe("guest@example.com");
      keys.push(req.headers()["idempotency-key"]);
      if (keys.length === 1) return route.abort();
      await route.fulfill({status:202,json:{success:true,delivery:"queued"}});
    });
    await page.goto("/booking-enquiry");
    for (const [name,value] of Object.entries({name:"Sample Guest",phone:"9876543210",email:"guest@example.com",message:"Please confirm availability"})) {
      await page.locator(`[name="${name}"]`).first().fill(value);
    }
    const send = page.getByRole("button",{name:"Send enquiry",exact:true});
    await send.click();
    await expect(page.getByText(/Could not send enquiry/)).toBeVisible();
    await send.click();
    await expect(page.getByText(/confirmation email is pending/)).toBeVisible();
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0],keys[0]]);
  });
}
