import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SETTINGS,
  parseFreeGamesPayload,
  fetchFreeGames,
  extractGameSlug,
  buildStoreUrl,
  isSafeHttpsUrl,
  isSafeStoreUrl,
  sanitizeCountry,
  sanitizeLocale
} from "../lib/egs-api.js";
import {
  isLoginUrl,
  isSafeAllowedOpenUrl,
  isSupportedAutoClaimHost,
  mergeSettings,
  normalizeTitleForDedup,
  sanitizeSettingsPatch
} from "../lib/launchers.js";
import {
  fetchAllFreeItems,
  parseGamerPowerGiveaways,
  parseItchToolsHtml,
  parseSteamSearchHtml
} from "../lib/providers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function testManifestAndFiles() {
  const manifestPath = path.join(rootDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "2.0.0");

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
    !hostPerms.some(
      (p) =>
        p.includes("/id/") ||
        p.includes("accounts.epicgames.com") ||
        p.includes("auth.gog.com") ||
        p.includes("connect.ubisoft.com") ||
        p.includes("steamcommunity.com/login")
    ),
    "host_permissions не должен затрагивать страницы входа"
  );

  // Контент-скрипты также не должны матчить домены логина
  const csMatches = manifest.content_scripts.flatMap((cs) => cs.matches || []);
  assert.ok(
    !csMatches.some((m) => m.includes("auth.gog.com") || m.includes("accounts.epicgames.com")),
    "content_scripts не должны запускаться на доменах авторизации"
  );

  console.log("OK: manifest.json v2.0.0, минимальные права и все указанные файлы в порядке");
}

function testLaunchersAndValidators() {
  // Обратная совместимость настроек с v1.0.0
  const migrated = mergeSettings({
    autoClaimEnabled: true,
    checkIntervalMinutes: 60,
    country: "us",
    locale: "en-US"
  });
  assert.equal(migrated.autoClaimEnabled, true);
  assert.equal(migrated.checkIntervalMinutes, 60);
  assert.equal(migrated.country, "US");
  assert.equal(migrated.locale, "en-US");
  assert.equal(migrated.launchers.steam.track, true);
  assert.equal(migrated.launchers.other.autoClaim, false);
  assert.equal(migrated.contentTypes.software, true);
  assert.equal(migrated.contentTypes.dlc, false);

  // Санитизация патча (принудительный autoClaim: false для other, фильтр невалидных значений)
  const patch = sanitizeSettingsPatch(
    {
      checkIntervalMinutes: 2,
      launchers: {
        steam: { track: false, autoClaim: true },
        other: { track: true, autoClaim: true },
        unknownLauncher: { track: true, autoClaim: true }
      },
      contentTypes: {
        dlc: true,
        invalidType: true
      }
    },
    DEFAULT_SETTINGS
  );
  assert.equal(patch.checkIntervalMinutes, undefined);
  assert.equal(patch.launchers.steam.track, false);
  assert.equal(patch.launchers.steam.autoClaim, true);
  assert.equal(patch.launchers.other.autoClaim, false);
  assert.equal(patch.launchers.unknownLauncher, undefined);
  assert.equal(patch.contentTypes.dlc, true);
  assert.equal(patch.contentTypes.invalidType, undefined);

  // Белый список URL для открытия
  assert.equal(isSafeAllowedOpenUrl("https://store.epicgames.com/ru/p/demo"), true);
  assert.equal(isSafeAllowedOpenUrl("https://store.steampowered.com/app/5711280/"), true);
  assert.equal(isSafeAllowedOpenUrl("https://www.gog.com/en/game/circle_empires"), true);
  assert.equal(isSafeAllowedOpenUrl("https://garagemonke.itch.io/rulebound"), true);
  assert.equal(isSafeAllowedOpenUrl("https://www.gamerpower.com/open/demo"), true);
  assert.equal(isSafeAllowedOpenUrl("https://evil.example.com/free"), false);
  assert.equal(isSafeAllowedOpenUrl("javascript:alert(1)"), false);

  // Хосты автозабора
  assert.equal(isSupportedAutoClaimHost("https://store.steampowered.com/app/5711280/", "steam"), true);
  assert.equal(isSupportedAutoClaimHost("https://www.gamerpower.com/open/demo", "gog"), true);
  assert.equal(isSupportedAutoClaimHost("https://evil.example.com/claim", "steam"), false);
  assert.equal(isSupportedAutoClaimHost("https://store.steampowered.com/app/1/", "other"), false);

  // Детектор страниц логина
  assert.equal(isLoginUrl("https://www.epicgames.com/id/login"), true);
  assert.equal(isLoginUrl("https://store.steampowered.com/login/"), true);
  assert.equal(isLoginUrl("https://auth.gog.com/auth"), true);
  assert.equal(isLoginUrl("https://itch.io/login"), true);
  assert.equal(isLoginUrl("https://connect.ubisoft.com/login"), true);
  assert.equal(isLoginUrl("https://store.steampowered.com/app/5711280/"), false);

  // Нормализация названий для дедупликации
  assert.equal(
    normalizeTitleForDedup("1000xRESIST (Epic Games) Giveaway"),
    normalizeTitleForDedup("1000xRESIST")
  );
  assert.equal(
    normalizeTitleForDedup("Vampire Party (Steam) Giveaway"),
    normalizeTitleForDedup("Vampire Party")
  );

  console.log("OK: lib/launchers.js (валидаторы, миграция, login URL, дедупликация) прошли тесты");
}

function testParserEdgeCases() {
  const now = Date.parse("2026-12-17T18:00:00.000Z");

  const mockPayload = {
    data: {
      Catalog: {
        searchStore: {
          elements: [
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
  assert.equal(active[0].launcher, "egs");
  assert.equal(active[0].contentType, "game");
  assert.equal(active[0].source, "egs_api");
  assert.equal(active[0].url, "https://store.epicgames.com/ru/p/my-time-at-sandrock");
  assert.equal(active[0].claimable, true);

  assert.equal(active[1].title, "Mega Indie Bundle");
  assert.equal(active[1].url, "https://store.epicgames.com/ru/bundles/mega-indie-bundle");
  assert.equal(active[1].originalPriceFormatted, "1 999 ₽");

  assert.equal(upcoming.length, 1, "Должна быть 1 предстоящая игра");
  assert.equal(upcoming[0].isMystery, true);
  assert.equal(upcoming[0].launcher, "egs");
  assert.equal(upcoming[0].slug, "");
  assert.equal(upcoming[0].url, "https://store.epicgames.com/ru/free-games");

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

function testMultiLauncherProviders() {
  // 1. Steam search HTML parser
  const steamHtml = `
    <a href="https://store.steampowered.com/app/24010/Train_Simulator_Classic/" data-ds-appid="24010" class="search_result_row">
      <div class="search_capsule"><img src="https://shared.fastly.steamstatic.com/24010.jpg"></div>
      <span class="title">Train Simulator Classic</span>
      <div class="search_price_discount_combined" data-price-final="599">
        <div class="discount_block" data-price-final="599" data-discount="80">
          <div class="discount_pct">-80%</div>
          <div class="discount_original_price">$29.99</div>
        </div>
      </div>
    </a>
    <a href="https://store.steampowered.com/app/5711280/Vampire_Party/" data-ds-appid="5711280" class="search_result_row">
      <div class="search_capsule"><img src="https://shared.fastly.steamstatic.com/5711280.jpg"></div>
      <span class="title">Vampire &amp; Party</span>
      <div class="search_price_discount_combined" data-price-final="0">
        <div class="discount_block" data-price-final="0" data-discount="100">
          <div class="discount_pct">-100%</div>
          <div class="discount_original_price">$1.99</div>
          <div class="discount_final_price">$0.00</div>
        </div>
      </div>
    </a>
  `;
  const steamItems = parseSteamSearchHtml(steamHtml, { contentType: "game" });
  assert.equal(steamItems.length, 1, "Steam должен отбросить платную позицию 599");
  assert.equal(steamItems[0].id, "5711280");
  assert.equal(steamItems[0].title, "Vampire & Party");
  assert.equal(steamItems[0].launcher, "steam");
  assert.equal(steamItems[0].claimable, true);
  assert.equal(steamItems[0].originalPriceFormatted, "$1.99");

  // 2. itch.io tools HTML parser
  const itchHtml = `
    <div class="game_cell has_cover">
      <a class="game_link" href="https://dev.itch.io/free-tool"><img data-lazy_src="https://img.itch.zone/free.png"></a>
      <a class="title" href="https://dev.itch.io/free-tool">Free Pixel Editor</a>
      <div class="price_value">$5.00</div>
      <div class="sale_tag">-100%</div>
    </div>
    <div class="game_cell has_cover">
      <a class="game_link" href="https://dev.itch.io/paid-tool"><img src="https://img.itch.zone/paid.png"></a>
      <a class="title" href="https://dev.itch.io/paid-tool">Half Off Tool</a>
      <div class="price_value">$10.00</div>
      <div class="sale_tag">-50%</div>
    </div>
  `;
  const itchTools = parseItchToolsHtml(itchHtml);
  assert.equal(itchTools.length, 1, "itch.io должен оставить только -100% инструмент");
  assert.equal(itchTools[0].title, "Free Pixel Editor");
  assert.equal(itchTools[0].launcher, "itchio");
  assert.equal(itchTools[0].contentType, "software");
  assert.equal(itchTools[0].originalPriceFormatted, "$5.00");

  // 3. GamerPower giveaways parser
  const gpPayload = [
    {
      id: 1,
      title: "1000xRESIST (Epic Games) Giveaway",
      worth: "$19.99",
      platforms: "PC, Epic Games Store",
      type: "Game",
      end_date: "2026-12-20 23:59:00",
      open_giveaway_url: "https://www.gamerpower.com/open/1000xresist",
      thumbnail: "https://www.gamerpower.com/offers/1.jpg",
      status: "Active"
    },
    {
      id: 2,
      title: "Circle Empires (GOG) Giveaway",
      worth: "$8.99",
      platforms: "PC, GOG",
      type: "Game",
      end_date: "2026-12-21 23:59:00",
      open_giveaway_url: "https://www.gamerpower.com/open/circle-empires",
      thumbnail: "https://www.gamerpower.com/offers/2.jpg",
      status: "Active"
    },
    {
      id: 3,
      title: "Dwarven Realms (Steam) Key Giveaway",
      worth: "$9.99",
      platforms: "PC, Steam",
      type: "Game",
      end_date: "N/A",
      open_giveaway_url: "https://www.gamerpower.com/open/dwarven",
      thumbnail: "https://www.gamerpower.com/offers/3.jpg",
      status: "Active"
    },
    {
      id: 4,
      title: "Mobile Only (Epic Games)",
      worth: "$5.99",
      platforms: "Epic Games Store, Android, iOS",
      type: "Game",
      end_date: "N/A",
      open_giveaway_url: "https://www.gamerpower.com/open/mobile",
      thumbnail: "https://www.gamerpower.com/offers/4.jpg",
      status: "Active"
    },
    {
      id: 5,
      title: "Cool Utility App",
      worth: "N/A",
      platforms: "PC",
      type: "Other",
      end_date: "N/A",
      open_giveaway_url: "https://www.gamerpower.com/open/utility",
      thumbnail: "https://www.gamerpower.com/offers/5.jpg",
      status: "Active"
    },
    {
      id: 6,
      title: "Hero Skin Pack",
      worth: "$4.99",
      platforms: "PC, Ubisoft Connect",
      type: "DLC",
      end_date: "N/A",
      open_giveaway_url: "https://www.gamerpower.com/open/skin",
      thumbnail: "https://www.gamerpower.com/offers/6.jpg",
      status: "Active"
    }
  ];

  const gpItems = parseGamerPowerGiveaways(gpPayload);
  assert.equal(gpItems.length, 5, "Мобильная раздача без PC должна быть отброшена");
  const byId = Object.fromEntries(gpItems.map((x) => [x.id, x]));
  assert.equal(byId["1"].launcher, "egs");
  assert.equal(byId["1"].title, "1000xRESIST");
  assert.equal(byId["2"].launcher, "gog");
  assert.equal(byId["2"].claimable, true);
  assert.equal(byId["3"].launcher, "steam");
  assert.equal(byId["3"].isKeyGiveaway, true);
  assert.equal(byId["3"].claimable, false);
  assert.equal(byId["5"].launcher, "other");
  assert.equal(byId["5"].contentType, "software");
  assert.equal(byId["5"].claimable, false);
  assert.equal(byId["6"].launcher, "ubisoft");
  assert.equal(byId["6"].contentType, "dlc");

  console.log("OK: парсеры Steam, itch.io Tools и GamerPower прошли все тесты");
}

async function testFetchAllDedupeAndFilters() {
  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes("freeGamesPromotions")) {
      return {
        ok: true,
        json: async () => ({
          data: {
            Catalog: {
              searchStore: {
                elements: [
                  {
                    id: "egs-1",
                    namespace: "ns",
                    title: "1000xRESIST",
                    offerType: "BASE_GAME",
                    productSlug: "1000xresist",
                    price: { totalPrice: { discountPrice: 0, originalPrice: 1999, fmtPrice: { originalPrice: "$19.99" } } },
                    promotions: {
                      promotionalOffers: [
                        {
                          promotionalOffers: [
                            {
                              startDate: "2020-01-01T00:00:00.000Z",
                              endDate: "2099-01-01T00:00:00.000Z",
                              discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 }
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
        })
      };
    }
    if (s.includes("store.steampowered.com")) {
      return {
        ok: true,
        json: async () => ({ results_html: "" })
      };
    }
    if (s.includes("itch.io/tools/on-sale")) {
      return { ok: true, text: async () => "" };
    }
    if (s.includes("gamerpower.com")) {
      return {
        ok: true,
        json: async () => [
          {
            id: 10,
            title: "1000xRESIST (Epic Games) Giveaway",
            worth: "$19.99",
            platforms: "PC, Epic Games Store",
            type: "Game",
            end_date: "2099-01-01 00:00:00",
            open_giveaway_url: "https://www.gamerpower.com/open/1000xresist",
            status: "Active"
          },
          {
            id: 11,
            title: "Circle Empires (GOG) Giveaway",
            worth: "$8.99",
            platforms: "PC, GOG",
            type: "Game",
            end_date: "2099-01-01 00:00:00",
            open_giveaway_url: "https://www.gamerpower.com/open/circle",
            status: "Active"
          }
        ]
      };
    }
    throw new Error(`Unexpected URL: ${s}`);
  };

  const settings = mergeSettings({
    launchers: {
      egs: { track: true, autoClaim: true },
      gog: { track: true, autoClaim: false },
      steam: { track: true, autoClaim: true },
      itchio: { track: true, autoClaim: true },
      ubisoft: { track: true, autoClaim: true },
      other: { track: true, autoClaim: false }
    }
  });

  const res = await fetchAllFreeItems(settings, { fetchImpl: mockFetch });
  assert.equal(res.active.length, 2, "Дубликат 1000xRESIST из GamerPower должен быть отброшен");
  const egsItem = res.active.find((x) => x.launcher === "egs");
  const gogItem = res.active.find((x) => x.launcher === "gog");
  assert.equal(egsItem.source, "egs_api", "Официальный EGS API должен иметь приоритет над GamerPower");
  assert.equal(egsItem.autoClaimAllowed, true);
  assert.equal(gogItem.autoClaimAllowed, false, "Выключенный autoClaim для GOG должен соблюдаться");

  console.log("OK: fetchAllFreeItems дедупликация и фильтры настроек прошли тесты");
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

  const T = sandbox.__FREE_TRACKER__;
  assert.ok(T && sandbox.__EGS_TRACKER__ === T);

  assert.deepEqual(T.parsePriceValue("Бесплатно").isZero, true);
  assert.deepEqual(T.parsePriceValue("Free").isZero, true);
  assert.deepEqual(T.parsePriceValue("0 ₽").isZero, true);
  assert.deepEqual(T.parsePriceValue("0,00 ₽").isZero, true);
  assert.deepEqual(T.parsePriceValue("$0.00").isZero, true);
  assert.deepEqual(T.parsePriceValue("USD 0.00").isZero, true);

  assert.equal(T.parsePriceValue("1 999 ₽").isZero, false);
  assert.equal(T.parsePriceValue("$29.99").isZero, false);
  assert.equal(T.parsePriceValue("0,99 €").isZero, false);
  assert.equal(T.parsePriceValue("Free trial $9.99").isZero, false);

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

async function testSteamClaimButtonSelection() {
  const code = fs.readFileSync(path.join(rootDir, "content/claim-steam.js"), "utf8");

  function makeBaseTracker(reported) {
    return {
      normalizeText: (v) => String(v || "").replace(/\s+/g, " ").trim().toLowerCase(),
      isVisible: () => true,
      isStruckThrough: () => false,
      parsePriceValue: (raw) => {
        const s = String(raw || "").trim();
        if (/бесплатно|free|^0(\s|$|[.,])/i.test(s)) {
          return { known: true, isZero: true, amount: 0 };
        }
        return { known: false };
      },
      detectCaptchaOrChallenge: () => ({ detected: false, reason: "" }),
      getTabJob: async () => ({
        active: true,
        status: "running",
        launcher: "steam",
        gameTitle: "Steam Test Game"
      }),
      reportEvent: async (payload) => {
        reported.push(payload);
      },
      updateBanner: () => {}
    };
  }

  // Сценарий 1: временная -100% скидка (Vampire Party) с формой freelicense и href="javascript:addToCart(...)"
  {
    const clicked = [];
    const submitted = [];
    const reported = [];

    const priceEl = { innerText: "0 руб.", textContent: "0 руб.", getAttribute: () => "" };
    const addToAccountLink = {
      tagName: "A",
      innerText: "Добавить на аккаунт",
      textContent: "Добавить на аккаунт",
      getAttribute: (name) => (name === "href" ? "javascript:addToCart(2031830);" : ""),
      closest: () => null,
      click: () => clicked.push("add_to_account_js_click")
    };
    const purchaseBlock = {
      getAttribute: () => "",
      querySelectorAll: (sel) => {
        if (sel.includes(".discount_final_price")) return [priceEl];
        if (sel.includes(".btn_blue_steamui")) return [addToAccountLink];
        return [];
      }
    };
    const form = {
      closest: (sel) => (sel === ".game_area_purchase_game" ? purchaseBlock : null),
      parentElement: purchaseBlock,
      submit: () => submitted.push("freelicense_form")
    };

    const mockTracker = makeBaseTracker(reported);
    const sandbox = {
      globalThis: {},
      window: { location: { pathname: "/app/5711280/" } },
      document: {
        cookie: "sessionid=abc123",
        body: { innerText: "Получить Vampire Party" },
        querySelector: (sel) => {
          if (sel === "#account_pulldown") return {};
          if (sel === 'input[name="sessionid"]') return { value: "abc123" };
          return null;
        },
        querySelectorAll: (sel) => {
          if (sel.includes("freelicense/addfreelicense")) return [form];
          if (sel.includes(".game_area_purchase_game")) return [purchaseBlock];
          return [];
        }
      },
      Event: class {},
      URLSearchParams,
      fetch: async () => {
        throw new Error("fetch не должен вызываться для формы addfreelicense");
      },
      setInterval: () => 1,
      clearInterval: () => {}
    };
    sandbox.globalThis = sandbox;
    sandbox.__FREE_TRACKER__ = mockTracker;
    sandbox.__EGS_TRACKER__ = mockTracker;

    vm.runInNewContext(code, sandbox);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.deepEqual(
      submitted,
      ["freelicense_form"],
      "Для -100% акции Steam должна отправляться форма addfreelicense"
    );
    assert.deepEqual(
      clicked,
      [],
      "Кнопка с href='javascript:addToCart(...)' НЕ должна кликаться (защита от CSP-ошибки)"
    );
    assert.equal(reported[0]?.type, "STEP_UPDATE");
  }

  // Сценарий 2: бесплатный продукт с AddFreeLicense(429584) -> same-origin POST, успех => CLAIMED
  {
    const clicked = [];
    const fetches = [];
    const reported = [];

    const priceEl = { innerText: "Бесплатно", textContent: "Бесплатно", getAttribute: () => "" };
    const downloadLink = {
      tagName: "A",
      innerText: "Загрузить",
      textContent: "Загрузить",
      getAttribute: (name) =>
        name === "href"
          ? "javascript:ShowGotSteamModal('steam://run/1214550', 'SUPER CIRCUIT BREAKERS - PAYNE')"
          : "",
      closest: (sel) => (sel === "a" ? downloadLink : null),
      click: () => clicked.push("download")
    };
    const addToLibrarySpan = {
      tagName: "SPAN",
      innerText: "Добавить в библиотеку",
      textContent: "Добавить в библиотеку",
      getAttribute: (name) => (name === "onclick" ? "AddFreeLicense(429584)" : ""),
      closest: () => null,
      click: () => clicked.push("inline_click")
    };
    const purchaseBlock = {
      getAttribute: (name) =>
        name === "aria-labelledby" ? "game_area_purchase_section_free_1214550" : "",
      querySelectorAll: (sel) => {
        if (sel.includes(".game_purchase_price")) return [priceEl];
        if (sel.includes(".btn_blue_steamui")) return [downloadLink, addToLibrarySpan];
        return [];
      }
    };

    const mockTracker = makeBaseTracker(reported);
    const sandbox = {
      globalThis: {},
      window: { location: { pathname: "/app/1214550/" } },
      document: {
        cookie: "sessionid=sess_ok_999",
        body: { innerText: "Загрузить SUPER CIRCUIT BREAKERS - PAYNE" },
        querySelector: (sel) => {
          if (sel === "#account_pulldown") return {};
          if (sel.includes("#freeGameBtn")) return downloadLink;
          return null;
        },
        querySelectorAll: (sel) => {
          if (sel.includes(".game_area_purchase_game")) return [purchaseBlock];
          return [];
        }
      },
      Event: class {},
      URLSearchParams,
      fetch: async (url, opts) => {
        fetches.push({ url, opts });
        return { ok: true, status: 200, json: async () => ({}) };
      },
      setInterval: () => 1,
      clearInterval: () => {}
    };
    sandbox.globalThis = sandbox;
    sandbox.__FREE_TRACKER__ = mockTracker;
    sandbox.__EGS_TRACKER__ = mockTracker;

    vm.runInNewContext(code, sandbox);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(fetches.length, 1);
    assert.equal(fetches[0].url, "https://store.steampowered.com/freelicense/addfreelicense/429584");
    assert.equal(fetches[0].opts.method, "POST");
    assert.equal(fetches[0].opts.body, "ajax=true&sessionid=sess_ok_999");
    assert.deepEqual(clicked, [], "Ни «Загрузить», ни inline onclick не должны кликаться");
    assert.equal(reported.at(-1)?.type, "CLAIMED");
  }

  // Сценарий 3: DLC без основной игры (purchaseresultdetail: 24) => MANUAL_REQUIRED
  {
    const reported = [];
    const priceEl = { innerText: "Бесплатно", textContent: "Бесплатно", getAttribute: () => "" };
    const addToLibrarySpan = {
      tagName: "SPAN",
      innerText: "Добавить в библиотеку",
      textContent: "Добавить в библиотеку",
      getAttribute: (name) => (name === "onclick" ? "AddFreeLicense(429584)" : ""),
      closest: () => null,
      click: () => {}
    };
    const purchaseBlock = {
      getAttribute: (name) =>
        name === "aria-labelledby" ? "game_area_purchase_section_free_1214550" : "",
      querySelectorAll: (sel) => {
        if (sel.includes(".game_purchase_price")) return [priceEl];
        if (sel.includes(".btn_blue_steamui")) return [addToLibrarySpan];
        return [];
      }
    };

    const mockTracker = makeBaseTracker(reported);
    const sandbox = {
      globalThis: {},
      window: { location: { pathname: "/app/1214550/" } },
      document: {
        cookie: "sessionid=sess_dlc",
        body: { innerText: "Доп. контент" },
        querySelector: (sel) => (sel === "#account_pulldown" ? {} : null),
        querySelectorAll: (sel) =>
          sel.includes(".game_area_purchase_game") ? [purchaseBlock] : []
      },
      Event: class {},
      URLSearchParams,
      fetch: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ purchaseresultdetail: 24 })
      }),
      setInterval: () => 1,
      clearInterval: () => {}
    };
    sandbox.globalThis = sandbox;
    sandbox.__FREE_TRACKER__ = mockTracker;
    sandbox.__EGS_TRACKER__ = mockTracker;

    vm.runInNewContext(code, sandbox);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(reported.at(-1)?.type, "MANUAL_REQUIRED");
    assert.match(reported.at(-1)?.reason || "", /основная игра/i);
  }

  console.log("OK: claim-steam.js прошёл все 3 сценария (форма freelicense, AddFreeLicense POST, DLC code 24)");
}

async function testLiveApis() {
  const egsRes = await fetchFreeGames({ locale: "ru", country: "" });
  assert.ok(Array.isArray(egsRes.active) && Array.isArray(egsRes.upcoming));

  const allRes = await fetchAllFreeItems(DEFAULT_SETTINGS);
  assert.ok(Array.isArray(allRes.active) && allRes.active.length > 0, "fetchAllFreeItems должен вернуть раздачи");

  const summary = allRes.active.reduce((acc, item) => {
    acc[item.launcher] = (acc[item.launcher] || 0) + 1;
    return acc;
  }, {});
  const errInfo =
    allRes.providerErrors.length > 0
      ? ` | ошибки: ${allRes.providerErrors.map((e) => `${e.label}:${e.error}`).join(", ")}`
      : "";
  console.log(
    `OK: живые API ответили (всего active=${allRes.active.length}, по лаунчерам=${JSON.stringify(summary)}${errInfo})`
  );
}

testManifestAndFiles();
testLaunchersAndValidators();
testParserEdgeCases();
testMultiLauncherProviders();
await testFetchAllDedupeAndFilters();
testPriceSafetyGuards();
await testSteamClaimButtonSelection();
await testLiveApis();
console.log("ALL TESTS PASSED");
