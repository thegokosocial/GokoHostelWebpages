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

for (const width of [390, 1280]) {
  for (const kind of ["Records", "Expenses", "Income"]) {
    test(`${kind} upload reports rejection and a successful retry at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const checkin = kind === "Records";
      const url = checkin ? "/api/admin/import" : "/api/admin/bulk-import-accounts";
      const uploads: string[] = [];
      await page.route("**/api/**", async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path === "/api/auth/session") {
          return route.fulfill({ json: { username: "fixture", role: "admin", permissions: {} } });
        }
        if (path !== url) return route.fulfill({ json: {} });
        if (req.headers()["content-type"].includes("application/json")) {
          expect(req.postDataJSON().action).toBe("template");
          return route.fulfill({ body: "template fixture" });
        }
        expect(req.headers()["content-type"]).toContain("multipart/form-data");
        uploads.push(req.postDataBuffer()!.toString());
        if (uploads.length === 1) return route.fulfill({ status: 400, json: { error: "Missing required columns." } });
        return route.fulfill({ json: { total: 3, inserted: 1, skipped: 1, failed: [{ row: 5, reason: "Invalid date" }] } });
      });
      await page.goto("/admin?section=management&tab=" + (checkin ? "bulkUpload" : "accountSettings"));
      if (checkin) {
        const file = page.waitForEvent("download");
        await page.getByRole("button", { name: /Download Template/ }).click();
        expect((await file).suggestedFilename()).toBe("checkin_import_template.xlsx");
      } else {
        await page.getByRole("button", { name: "Bulk " + kind, exact: true }).click();
      }
      for (const name of ["invalid.xlsx", "corrected.xlsx"]) {
        await page.getByLabel("Upload Excel file").setInputFiles({
          name, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: Buffer.from("synthetic upload"),
        });
        await page.getByRole("button", { name: "Import " + kind, exact: true }).click();
        if (name === "invalid.xlsx") {
          await expect(page.getByText("Missing required columns.")).toBeVisible();
          await page.getByRole("button", { name: "Remove selected file" }).click();
        }
      }
      await expect(page.getByRole("heading", { name: "Import Results" })).toBeVisible();
      await expect(page.getByText("Skipped (duplicates)")).toBeVisible();
      await expect(page.getByText(/Invalid date/)).toBeVisible();
      expect(uploads).toHaveLength(2);
      expect(uploads[1]).toContain('filename="corrected.xlsx"');
      if (!checkin) expect(uploads[1]).toContain('name="importType"\r\n\r\n' + kind.toLowerCase());
    });
  }
}
