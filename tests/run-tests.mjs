import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
  parseFreeGamesPayload,
  fetchFreeGames,
  extractGameSlug,
  buildStoreUrl,
  isSafeHttpsUrl,
  isSafeStoreUrl,
  sanitizeCountry,
  sanitizeLocale
} from "../lib/egs-api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function testManifestAndFiles() {
  const manifestPath = path.join(rootDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.manifest_version, 3);

  const requiredFiles = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((cs) => cs.js)
  ];

  for (const rel of requiredFiles) {
    const abs = path.join(rootDir, rel);
    assert.ok(fs.existsSync(abs), `Файл из manifest.json не найден: ${rel}`);
  }

  // Проверка минимальных прав (security)
  const hostPerms = manifest.host_permissions || [];
  assert.ok(
    !hostPerms.some((p) => p.includes("<all_urls>") || p === "https://*.epicgames.com/*"),
    "host_permissions не должен содержать широкие wildcard-права"
  );
  assert.ok(
    !hostPerms.some((p) => p.includes("/id/") || p.includes("accounts.epicgames.com")),
    "host_permissions не должен затрагивать страницы входа Epic Games"
  );

  console.log("OK: manifest.json, минимальные права и все указанные файлы в порядке");
}

function testParserEdgeCases() {
  const now = Date.parse("2026-12-17T18:00:00.000Z");

  const mockPayload = {
    data: {
      Catalog: {
        searchStore: {
          elements: [
            // 1. Раскрытая mystery-игра (как My Time at Sandrock в Holiday Sale)
            {
              id: "id-mystery-open",
              namespace: "ns-1",
              title: "My Time at Sandrock",
              offerType: "OTHERS",
              productSlug: "my-time-at-sandrock",
              urlSlug: "holidaysale-mysterygame2-2026",
              keyImages: [{ type: "OfferImageWide", url: "https://cdn.example/sandrock.jpg" }],
              price: { totalPrice: { discountPrice: 0, originalPrice: 0, fmtPrice: { originalPrice: "0" } } },
              promotions: {
                promotionalOffers: [
                  {
                    promotionalOffers: [
                      {
                        startDate: "2026-12-17T16:00:00.000Z",
                        endDate: "2026-12-18T16:00:00.000Z",
                        discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 }
                      }
                    ]
                  }
                ],
                upcomingPromotionalOffers: []
              }
            },
            // 2. Нераскрытая предстоящая mystery-игра с productSlug: "[]"
            {
              id: "id-mystery-closed",
              namespace: "ns-1",
              title: "Mystery Game 3 - Holiday Sale 2026",
              offerType: "OTHERS",
              productSlug: "[]",
              urlSlug: "holidaysale-mysterygame3-2026",
              keyImages: [{ type: "VaultClosed", url: "https://cdn.example/vault.jpg" }],
              price: { totalPrice: { discountPrice: 0, originalPrice: 0, fmtPrice: { originalPrice: "0" } } },
              promotions: {
                promotionalOffers: [],
                upcomingPromotionalOffers: [
                  {
                    promotionalOffers: [
                      {
                        startDate: "2026-12-18T16:00:00.000Z",
                        endDate: "2026-12-19T16:00:00.000Z",
                        discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 }
                      }
                    ]
                  }
                ]
              }
            },
            // 3. Обычный бандл со slug в catalogNs.mappings и суффиксом /home
            {
              id: "id-bundle",
              namespace: "ns-2",
              title: "Mega Indie Bundle",
              offerType: "BUNDLE",
              productSlug: "mega-indie-bundle/home",
              catalogNs: { mappings: [{ pageType: "productHome", pageSlug: "mega-indie-bundle" }] },
              keyImages: [{ type: "Thumbnail", url: "https://cdn.example/bundle.jpg" }],
              price: { totalPrice: { discountPrice: 0, originalPrice: 1999, fmtPrice: { originalPrice: "1 999 ₽" } } },
              promotions: {
                promotionalOffers: [
                  {
                    promotionalOffers: [
                      {
                        startDate: "2026-12-10T16:00:00.000Z",
                        endDate: "2026-12-24T16:00:00.000Z",
                        discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 }
                      }
                    ]
                  }
                ],
                upcomingPromotionalOffers: []
              }
            },
            // 4. Платная игра со скидкой 50% (НЕ должна попасть ни в active, ни в upcoming)
            {
              id: "id-paid",
              namespace: "ns-3",
              title: "Paid Game 50% Off",
              offerType: "BASE_GAME",
              productSlug: "paid-game",
              price: { totalPrice: { discountPrice: 999, originalPrice: 1999, fmtPrice: { originalPrice: "1 999 ₽" } } },
              promotions: {
                promotionalOffers: [
                  {
                    promotionalOffers: [
                      {
                        startDate: "2026-12-10T16:00:00.000Z",
                        endDate: "2026-12-24T16:00:00.000Z",
                        discountSetting: { discountType: "PERCENTAGE", discountPercentage: 50 }
                      }
                    ]
                  }
                ],
                upcomingPromotionalOffers: []
              }
            }
          ]
        }
      }
    }
  };

  const { active, upcoming } = parseFreeGamesPayload(mockPayload, { now, locale: "ru" });

  assert.equal(active.length, 2, "Должно быть 2 активные бесплатные игры");
  assert.equal(active[0].title, "My Time at Sandrock");
  assert.equal(active[0].url, "https://store.epicgames.com/ru/p/my-time-at-sandrock");
  assert.equal(active[0].claimable, true);

  assert.equal(active[1].title, "Mega Indie Bundle");
  assert.equal(active[1].url, "https://store.epicgames.com/ru/bundles/mega-indie-bundle");
  assert.equal(active[1].originalPriceFormatted, "1 999 ₽");

  assert.equal(upcoming.length, 1, "Должна быть 1 предстоящая игра");
  assert.equal(upcoming[0].isMystery, true);
  assert.equal(upcoming[0].slug, "");
  assert.equal(upcoming[0].url, "https://store.epicgames.com/ru/free-games");

  // Проверяем extractGameSlug / buildStoreUrl / security-валидаторы на edge cases
  assert.equal(extractGameSlug({ productSlug: "some-game/home" }), "some-game");
  assert.equal(extractGameSlug({ productSlug: "[]" }), "");
  assert.equal(extractGameSlug({ productSlug: "../../evil?x=1" }), "");
  assert.equal(extractGameSlug({ productSlug: "game@evil.com" }), "");
  assert.equal(buildStoreUrl({ offerType: "BASE_GAME" }, "demo", "en-US"), "https://store.epicgames.com/en-US/p/demo");
  assert.equal(buildStoreUrl({ offerType: "BASE_GAME" }, "../../evil", "ru"), "https://store.epicgames.com/ru/free-games");

  assert.equal(isSafeHttpsUrl("https://cdn1.epicgames.com/img.png"), true);
  assert.equal(isSafeHttpsUrl("javascript:alert(1)"), false);
  assert.equal(isSafeHttpsUrl("http://store.epicgames.com/ru/p/x"), false);
  assert.equal(isSafeStoreUrl("https://store.epicgames.com/ru/p/my-time-at-sandrock"), true);
  assert.equal(isSafeStoreUrl("https://evil.example.com/ru/p/my-time-at-sandrock"), false);
  assert.equal(sanitizeCountry("us"), "US");
  assert.equal(sanitizeCountry("US&evil=1"), "");
  assert.equal(sanitizeLocale("en-US"), "en-US");
  assert.equal(sanitizeLocale("../../etc"), "ru");

  console.log("OK: парсер EGS API и security-валидаторы прошли все тесты");
}

function testPriceSafetyGuards() {
  const code = fs.readFileSync(path.join(rootDir, "content/claim-common.js"), "utf8");
  const sandbox = {
    globalThis: {},
    window: {},
    document: {},
    Element: class {},
    chrome: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  const T = sandbox.__EGS_TRACKER__;
  assert.ok(T && typeof T.parsePriceValue === "function");
  assert.ok(typeof T.evaluateCheckoutSummaryText === "function");

  // Нулевые цены
  assert.deepEqual(T.parsePriceValue("Бесплатно").isZero, true);
  assert.deepEqual(T.parsePriceValue("Free").isZero, true);
  assert.deepEqual(T.parsePriceValue("0 ₽").isZero, true);
  assert.deepEqual(T.parsePriceValue("0,00 ₽").isZero, true);
  assert.deepEqual(T.parsePriceValue("$0.00").isZero, true);
  assert.deepEqual(T.parsePriceValue("USD 0.00").isZero, true);

  // Платные цены (должны определяться как НЕ ноль!)
  assert.equal(T.parsePriceValue("1 999 ₽").isZero, false);
  assert.equal(T.parsePriceValue("$29.99").isZero, false);
  assert.equal(T.parsePriceValue("0,99 €").isZero, false);
  assert.equal(T.parsePriceValue("Free trial $9.99").isZero, false);

  // Проверка сводки заказа на русском и английском
  assert.equal(
    T.evaluateCheckoutSummaryText("Цена\n2 499 ₽\nСкидка\n-2 499 ₽\nИтого\n0,00 ₽"),
    "zero"
  );
  assert.equal(
    T.evaluateCheckoutSummaryText("Price $29.99\nSale Discount -$29.99\nTotal $0.00"),
    "zero"
  );
  assert.equal(
    T.evaluateCheckoutSummaryText("Цена\n2 499 ₽\nСкидка\n-500 ₽\nИтого\n1 999 ₽"),
    "nonzero"
  );
  assert.equal(
    T.evaluateCheckoutSummaryText("Price $29.99\nYou Pay $14.99"),
    "nonzero"
  );
  assert.equal(
    T.evaluateCheckoutSummaryText("Добро пожаловать в Epic Games Store"),
    "unknown"
  );

  // Новый экспресс-экран чекаута EGS (2026) на русском и английском — с упоминанием возраста 18+
  assert.equal(
    T.evaluateCheckoutSummaryText(
      "Оформление покупки\nMy Time at Sandrock\n0,00 TRY\nЭто бесплатно. Добавьте это в свою библиотеку, чтобы начать.\nДобавить в библиотеку\nНажимая «Добавить в библиотеку», вы подтверждаете, что вы старше 18 и принимаете соглашение."
    ),
    "zero"
  );
  assert.equal(
    T.evaluateCheckoutSummaryText(
      "Checkout\nMy Time at Sandrock\n$0.00\nIt's free. Add it to your library to get started.\nAdd to Library\nBy clicking Add to Library you confirm you are 18+."
    ),
    "zero"
  );
  // Защита: если на таком экране вдруг ненулевая цена (даже в длинной строке) — строго nonzero!
  assert.equal(
    T.evaluateCheckoutSummaryText(
      "Оформление покупки\nSome Game\n149,00 TRY\nЭто бесплатно. Добавьте это в свою библиотеку, чтобы начать."
    ),
    "nonzero"
  );
  assert.equal(
    T.evaluateCheckoutSummaryText(
      "Оформление покупки\nЭто бесплатно. Добавьте это в свою библиотеку, но полная версия стоит 1 999 ₽ прямо сейчас."
    ),
    "nonzero"
  );

  console.log("OK: защитные проверки нулевой цены (price guards) прошли все тесты");
}

async function testLiveEgsApi() {
  const res = await fetchFreeGames({ locale: "ru", country: "" });
  assert.ok(Array.isArray(res.active), "active должен быть массивом");
  assert.ok(Array.isArray(res.upcoming), "upcoming должен быть массивом");
  assert.ok(
    res.active.length + res.upcoming.length > 0,
    "Живой EGS API должен вернуть хотя бы одну игру"
  );
  console.log(
    `OK: живой EGS API ответил успешно (сейчас: ${res.active.map((g) => g.title).join(", ") || "нет"}; скоро: ${res.upcoming.map((g) => g.title).join(", ") || "нет"})`
  );
}

testManifestAndFiles();
testParserEdgeCases();
testPriceSafetyGuards();
await testLiveEgsApi();
console.log("ALL TESTS PASSED");
