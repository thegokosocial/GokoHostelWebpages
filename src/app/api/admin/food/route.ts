import { NextRequest, NextResponse } from "next/server";
import {
  getAllMenuCategories, addMenuCategory, updateMenuCategory, deleteMenuCategory,
  getAllMenuItems, addMenuItem, updateMenuItem, deleteMenuItem,
  getMenuItemById,
  toggleMenuItemAvailability, getMenuItemsByCategory,
  getSetting, setSetting,
  addStock as addStockQuery, getLowStockItems as getLowStockItemsQuery,
} from "@/db/queries";
import { authenticateUser } from "@/lib/auth";
import { actionAllowed, type ActionPerm } from "@/lib/actionPermissions";
import { sanitizeFoodImageUrl } from "@/lib/foodImage";
import { mediaUrlToKey, sanitizeBillPaymentQrUrl } from "@/lib/mediaKeys";
import { deleteMediaKeys } from "@/lib/mediaR2";
import { BILL_SETTINGS_KEYS, brandingFromSettings, parseAccentHex } from "@/lib/foodBillFormat";
import { BILL_QR_MODE_KEY, parseBillQrMode, shouldRetireOpenFoodQrsOnModeChange } from "@/lib/foodBillQrMode";
import { foodTaxPercent } from "@/lib/foodLookup";

async function deleteMenuPhotos(urls: Array<string | null | undefined>) {
  const keys = urls
    .map((url) => mediaUrlToKey(String(url || "")))
    .filter((key): key is string => Boolean(key?.startsWith("menu/")));
  if (!keys.length) return;
  try {
    await deleteMediaKeys(keys);
  } catch (error) {
    console.error("Could not delete replaced menu photo:", error);
  }
}

const FOOD_SETTINGS_KEYS = [
  "food_kitchen_whatsapp",
  "food_tax_rate",
  "food_kitchen_hours",
  "food_kitchen_open",
  "food_kitchen_close",
  "food_tab_limit",
  "food_checkout_grace_days",
  "food_cafe_tables",
  "food_auto_release_paid_tables",
  "food_confirm_with_guest",
  "food_payment_history_days",
  "food_kannada_kitchen_print",
  "food_kannada_kitchen_display",
  "food_approval_in_kitchen",
  "food_kitchen_busy",
  "food_customer_whatsapp",
  "food_show_out_of_stock",
  ...BILL_SETTINGS_KEYS,
];

const FOOD_ACTION_PERMISSIONS: Record<string, ActionPerm> = {
  getCategories: "canViewMenu",
  getMenuItems: "canViewMenu",
  getMenuItemsByCategory: "canViewMenu",
  addCategory: "canManageMenuCategories",
  updateCategory: "canManageMenuCategories",
  toggleCategoryAvailability: "canToggleMenuAvailability",
  deleteCategory: "canManageMenuCategories",
  addMenuItem: "canManageMenuItems",
  updateMenuItem: "canManageMenuItems",
  deleteMenuItem: "canManageMenuItems",
  toggleItemAvailability: "canToggleMenuAvailability",
  bulkToggleAvailability: "canToggleMenuAvailability",
  addStock: "canManageInventory",
  getLowStockItems: "canManageInventory",
  getFoodSettings: "canManageFoodSettings",
  updateFoodSettings: "canManageFoodSettings",
  getBillBranding: ["canGenerateFoodBills", "canManageFoodSettings", "canViewFoodOrders"],
};

async function deleteBillQr(urls: Array<string | null | undefined>) {
  const keys = urls
    .map((url) => mediaUrlToKey(String(url || "")))
    .filter((key): key is string => Boolean(key?.startsWith("bills/")));
  if (!keys.length) return;
  try {
    await deleteMediaKeys(keys);
  } catch (error) {
    console.error("Could not delete replaced bill QR:", error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { password, username, action, ...params } = body;

    const auth = await authenticateUser(password, username);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const required = FOOD_ACTION_PERMISSIONS[action];
    const access = actionAllowed(auth.role, auth.permissions, required || "admin_only");
    if (access !== "allowed") {
      return NextResponse.json({ error: access === "admin_required" ? "Admin access required" : "Insufficient permissions" }, { status: 403 });
    }
    const canManageInventory = actionAllowed(auth.role, auth.permissions, "canManageInventory") === "allowed";

    switch (action) {
      // --- Categories ---
      case "getCategories": {
        const categories = await getAllMenuCategories();
        const allItems = await getAllMenuItems();
        const countsMap: Record<number, number> = {};
        for (const item of allItems) {
          countsMap[item.categoryId] = (countsMap[item.categoryId] || 0) + 1;
        }
        return NextResponse.json({
          categories: categories.map((c) => ({ ...c, itemCount: countsMap[c.id] || 0 })),
        });
      }

      case "addCategory": {
        const { name, nameKannada, icon, description, displayOrder, discountExempt } = params;
        if (!name?.trim()) return NextResponse.json({ error: "Name is required" }, { status: 400 });
        await addMenuCategory({
          name: name.trim(),
          nameKannada: nameKannada || "",
          icon: icon || "🍽️",
          description: description || "",
          displayOrder: displayOrder ?? 0,
          discountExempt: discountExempt ? 1 : 0,
        });
        return NextResponse.json({ ok: true });
      }

      case "updateCategory": {
        const { id, ...data } = params;
        if (!id) return NextResponse.json({ error: "ID is required" }, { status: 400 });
        await updateMenuCategory(id, data);
        return NextResponse.json({ ok: true });
      }

      case "toggleCategoryAvailability": {
        const { id, isActive } = params;
        if (!id || isActive === undefined) return NextResponse.json({ error: "id and isActive are required" }, { status: 400 });
        await updateMenuCategory(id, { isActive: isActive ? 1 : 0 });
        return NextResponse.json({ ok: true });
      }

      case "deleteCategory": {
        const { id } = params;
        if (!id) return NextResponse.json({ error: "ID is required" }, { status: 400 });
        await deleteMenuCategory(id);
        return NextResponse.json({ ok: true });
      }

      // --- Menu Items ---
      case "getMenuItems": {
        const items = await getAllMenuItems();
        const categories = await getAllMenuCategories();
        const catMap: Record<number, string> = {};
        for (const c of categories) catMap[c.id] = c.name;
        return NextResponse.json({
          items: items.map((item) => ({
            ...item,
            categoryName: catMap[item.categoryId] || "Unknown",
          })),
        });
      }

      case "getMenuItemsByCategory": {
        const { categoryId } = params;
        if (!categoryId) return NextResponse.json({ error: "categoryId is required" }, { status: 400 });
        const items = await getMenuItemsByCategory(categoryId);
        return NextResponse.json({ items });
      }

      case "addMenuItem": {
        const { categoryId, name, nameKannada, description, price, priceText, priceOnRequest, indicativeMinPrice, indicativeMaxPrice, priceBasis, tags, ingredients, imageUrl, displayOrder, trackInventory, stockQuantity, lowStockThreshold } = params;
        if (!categoryId || !name?.trim()) return NextResponse.json({ error: "categoryId and name are required" }, { status: 400 });
        const variablePrice = priceOnRequest ? 1 : 0;
        if (typeof price !== "number" || price < 0 || (!variablePrice && price <= 0)) return NextResponse.json({ error: "Valid price is required" }, { status: 400 });
        const minPrice = Number(indicativeMinPrice) || 0;
        const maxPrice = Number(indicativeMaxPrice) || 0;
        if ((minPrice > 0) !== (maxPrice > 0) || minPrice > maxPrice) return NextResponse.json({ error: "Enter a complete valid price range" }, { status: 400 });
        const safeImageUrl = sanitizeFoodImageUrl(imageUrl);
        if (imageUrl && !safeImageUrl) return NextResponse.json({ error: "Invalid item photo" }, { status: 400 });
        await addMenuItem({
          categoryId,
          name: name.trim(),
          nameKannada: nameKannada || "",
          description: description || "",
          price,
          priceOnRequest: variablePrice,
          indicativeMinPrice: minPrice,
          indicativeMaxPrice: maxPrice,
          priceBasis: priceBasis || "per portion",
          priceText: priceText || "",
          tags: typeof tags === "string" ? tags : JSON.stringify(tags || []),
          ingredients: typeof ingredients === "string" ? ingredients : JSON.stringify(ingredients || []),
          imageUrl: safeImageUrl,
          displayOrder: displayOrder ?? 0,
          trackInventory: canManageInventory ? trackInventory ?? 0 : 0,
          stockQuantity: canManageInventory ? stockQuantity ?? 0 : 0,
          lowStockThreshold: canManageInventory ? lowStockThreshold ?? 5 : 5,
        });
        return NextResponse.json({ ok: true });
      }

      case "updateMenuItem": {
        const { id, ...data } = params;
        if (!id) return NextResponse.json({ error: "ID is required" }, { status: 400 });
        const previous = await getMenuItemById(id);
        if (!previous) return NextResponse.json({ error: "Menu item not found" }, { status: 404 });
        if (data.tags && typeof data.tags !== "string") data.tags = JSON.stringify(data.tags);
        if (data.ingredients && typeof data.ingredients !== "string") data.ingredients = JSON.stringify(data.ingredients);
        const variablePrice = data.priceOnRequest !== undefined ? !!data.priceOnRequest : !!previous.priceOnRequest;
        if (variablePrice) data.price = 0;
        if (Object.prototype.hasOwnProperty.call(data, "price") && typeof data.price !== "number") return NextResponse.json({ error: "Valid price is required" }, { status: 400 });
        if (!variablePrice && (!Object.prototype.hasOwnProperty.call(data, "price") ? previous.price <= 0 : data.price <= 0)) return NextResponse.json({ error: "Valid price is required" }, { status: 400 });
        const nextMin = Number(data.indicativeMinPrice) || 0;
        const nextMax = Number(data.indicativeMaxPrice) || 0;
        if ((nextMin > 0) !== (nextMax > 0) || nextMin > nextMax) return NextResponse.json({ error: "Enter a complete valid price range" }, { status: 400 });
        if (Object.prototype.hasOwnProperty.call(data, "imageUrl")) {
          const safeImageUrl = sanitizeFoodImageUrl(data.imageUrl);
          if (data.imageUrl && !safeImageUrl) return NextResponse.json({ error: "Invalid item photo" }, { status: 400 });
          data.imageUrl = safeImageUrl;
        }
        if (!canManageInventory) {
          delete data.trackInventory;
          delete data.stockQuantity;
          delete data.lowStockThreshold;
        }
        await updateMenuItem(id, data);
        if (Object.prototype.hasOwnProperty.call(data, "imageUrl") && previous.imageUrl !== data.imageUrl) {
          await deleteMenuPhotos([previous.imageUrl]);
        }
        return NextResponse.json({ ok: true });
      }

      case "deleteMenuItem": {
        const { id } = params;
        if (!id) return NextResponse.json({ error: "ID is required" }, { status: 400 });
        await deleteMenuItem(id);
        return NextResponse.json({ ok: true });
      }

      case "toggleItemAvailability": {
        const { id, isAvailable } = params;
        if (!id || isAvailable === undefined) return NextResponse.json({ error: "id and isAvailable are required" }, { status: 400 });
        await toggleMenuItemAvailability(id, isAvailable ? 1 : 0);
        return NextResponse.json({ ok: true });
      }

      case "bulkToggleAvailability": {
        const { categoryId, isAvailable } = params;
        if (!categoryId || isAvailable === undefined) return NextResponse.json({ error: "categoryId and isAvailable required" }, { status: 400 });
        const items = await getMenuItemsByCategory(categoryId);
        for (const item of items) {
          await toggleMenuItemAvailability(item.id, isAvailable ? 1 : 0);
        }
        return NextResponse.json({ ok: true, updated: items.length });
      }

      // --- Inventory ---
      case "addStock": {
        const { menuItemId, quantity } = params;
        if (!menuItemId || !quantity || quantity < 1) return NextResponse.json({ error: "menuItemId and positive quantity required" }, { status: 400 });
        await addStockQuery(menuItemId, quantity);
        return NextResponse.json({ ok: true });
      }

      case "getLowStockItems": {
        const lowStockItems = await getLowStockItemsQuery();
        return NextResponse.json({ items: lowStockItems });
      }

      // --- Food Settings ---
      case "getFoodSettings": {
        const result: Record<string, string> = {};
        for (const key of FOOD_SETTINGS_KEYS) {
          result[key] = (await getSetting(key)) ?? "";
        }
        return NextResponse.json({ settings: result });
      }

      case "getBillBranding": {
        const settings: Record<string, string> = {};
        for (const key of BILL_SETTINGS_KEYS) {
          settings[key] = (await getSetting(key)) ?? "";
        }
        const taxRaw = (await getSetting("food_tax_rate")) ?? "";
        return NextResponse.json({
          settings,
          taxRate: foodTaxPercent(taxRaw),
          branding: brandingFromSettings(settings),
        });
      }

      case "updateFoodSettings": {
        const { settings: settingsData } = params;
        if (!settingsData || typeof settingsData !== "object") {
          return NextResponse.json({ error: "settings object is required" }, { status: 400 });
        }
        const nextSettings = { ...(settingsData as Record<string, unknown>) };
        let prevQrUrl = "";
        if ("food_bill_payment_qr_url" in nextSettings) {
          const nextUrl = sanitizeBillPaymentQrUrl(String(nextSettings.food_bill_payment_qr_url ?? ""));
          nextSettings.food_bill_payment_qr_url = nextUrl;
          prevQrUrl = (await getSetting("food_bill_payment_qr_url")) ?? "";
        }
        if ("food_bill_accent" in nextSettings) {
          nextSettings.food_bill_accent = parseAccentHex(String(nextSettings.food_bill_accent || ""));
        }

        let retiredFoodQrAttemptIds: string[] = [];
        let skippedCapturedFoodQrIds: string[] = [];
        if (BILL_QR_MODE_KEY in nextSettings) {
          const prevMode = parseBillQrMode(await getSetting(BILL_QR_MODE_KEY));
          const nextMode = parseBillQrMode(String(nextSettings[BILL_QR_MODE_KEY] ?? ""));
          if (shouldRetireOpenFoodQrsOnModeChange(prevMode, nextMode)) {
            const { retireAllOpenFoodQrAttempts } = await import("@/lib/foodQrPayment");
            const retired = await retireAllOpenFoodQrAttempts();
            retiredFoodQrAttemptIds = retired.retiredAttemptIds;
            skippedCapturedFoodQrIds = retired.skippedCapturedIds;
          }
        }

        const allowed = new Set<string>(FOOD_SETTINGS_KEYS);
        for (const [key, value] of Object.entries(nextSettings)) {
          if (allowed.has(key)) {
            await setSetting(key, String(value));
          }
        }
        // Delete old R2 only after settings write succeeds
        if (
          "food_bill_payment_qr_url" in nextSettings &&
          prevQrUrl &&
          prevQrUrl !== String(nextSettings.food_bill_payment_qr_url || "")
        ) {
          await deleteBillQr([prevQrUrl]);
        }
        return NextResponse.json({
          ok: true,
          retiredFoodQrAttemptIds,
          skippedCapturedFoodQrIds,
        });
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (err: any) {
    console.error("Admin food API error:", err);
    const raw = err?.message || "Internal error";
    const cause = err?.cause?.message || "";
    if (/FOREIGN KEY constraint failed/i.test(`${raw} ${cause}`)) {
      return NextResponse.json({ error: "This record is referenced by existing orders and cannot be removed.", code: "CONFLICT" }, { status: 409 });
    }
    const userMessage = raw.includes("Failed query") || raw.includes("D1_ERROR")
      ? "Database temporarily unavailable. Please try again."
      : raw;
    return NextResponse.json({ error: userMessage }, { status: 500 });
  }
}
