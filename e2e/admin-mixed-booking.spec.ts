import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test("staff can select a Mixed double for four guests at width " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    const creates: Record<string, unknown>[] = [];
    await page.route("**/api/**", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === "/api/auth/session") return route.fulfill({status:401,json:{authenticated:false}});
      if (path === "/api/auth/login") return route.fulfill({json:{role:"admin",username:"desk",permissions:{}}});
      const body = path.startsWith("/api/admin/") ? JSON.parse(req.postData() || "{}") : {};
      if (body.action === "auth") return route.fulfill({json:{role:"admin",permissions:{}}});
      if (body.action === "getCalendarData") return route.fulfill({json:{
        bookings:[], assignments:[], dorms:[{id:1,name:"Dorm 1",
          availability:{[body.startDate]:{online:0,offline:0,assigned:0,total:1,blocked:0,unassignedOta:0,websiteHeld:1}},
          beds:[{id:1,bedId:"DOUBLE 1",dormId:1,availability:{[body.startDate]:"website"}}],
        }],
      }});
      if (body.action === "getAvailableBeds") return route.fulfill({json:{
        units:["online","mixed"].map((pool,i) => ({
          key:"1:double:"+(i+3),label:"DOUBLE "+(i+3),dormId:1,dormName:"Dorm 1",
          type:"Double",capacity:2,bedIds:[5+i*2,6+i*2],pool,
        })),dormStayTotals:{1:2000},
      }});
      if (body.action === "createBooking") creates.push(body);
      return route.fulfill({json:{success:true,bookings:[],assignments:[],dorms:[]}});
    });
    await page.goto("/admin?section=bookings");
    await page.locator("#admin-user").fill("desk");
    await page.locator("#admin-pw").fill("test-only");
    await page.getByRole("button",{name:"Login"}).click();
    await expect(page.getByRole("button",{name:/Temporary website hold/})).toBeVisible();
    await page.locator("button").filter({hasText:"New Booking"}).first().click();
    await page.getByPlaceholder("Full name").fill("Test guest");
    await page.getByPlaceholder("+91...",{exact:true}).fill("9999999999");
    await page.getByRole("spinbutton").first().fill("4");
    await page.getByRole("button",{name:/DOUBLE 3/}).click();
    const save = page.getByRole("button",{name:"Create Booking"});
    await expect(save).toBeDisabled();
    await page.getByRole("button",{name:/DOUBLE 4.*Mixed/}).click();
    await save.click();
    await expect(save).toBeHidden();
    expect(creates).toMatchObject([{persons:4,platform:"walkin",bedIds:[5,6,7,8],staySubtotal:4000}]);
  });
}
