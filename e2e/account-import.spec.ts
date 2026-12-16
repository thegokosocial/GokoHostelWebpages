import { expect, test } from "@playwright/test";

for (const [role, width] of [["admin", 1280], ["admin", 390], ["manager", 1280], ["staff", 390]] as const) {
  test(`account import templates for ${role} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const actions: string[] = [];
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/auth/session") {
        return route.fulfill({ json: { username: "fixture", role, permissions: {
          canViewManagement: true, canManageAccountSettings: true, canAddExpense: true, canAddIncome: true,
        } } });
      }
      if (path === "/api/admin/bulk-import-accounts") {
        actions.push(request.postDataJSON().action);
        return route.fulfill({ body: "workbook fixture" });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto("/admin?section=management&tab=accountSettings");
    for (const [label, kind] of [["Expenses", "expense"], ["Income", "income"]]) {
      await page.getByRole("button", { name: "Bulk " + label, exact: true }).click();
      const download = page.getByRole("button", { name: /Download Template/ });
      if (role === "admin") {
        const file = page.waitForEvent("download");
        await download.click();
        expect((await file).suggestedFilename()).toBe(kind + "_import_template.xlsx");
      } else {
        await expect(page.getByText("Only admins can bulk upload " + label.toLowerCase() + ".")).toBeVisible();
        await expect(download).toHaveCount(0);
      }
    }
    expect(actions).toEqual(role === "admin" ? ["expenseTemplate", "incomeTemplate"] : []);
  });
}
