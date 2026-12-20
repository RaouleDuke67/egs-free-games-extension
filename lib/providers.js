import { fetchFreeGames } from "./egs-api.js";
import {
  LAUNCHERS,
  isSafeAllowedOpenUrl,
  isSafeHttpsUrl,
  mergeSettings,
  normalizeTitleForDedup,
  sanitizeCountry,
  sanitizeLocale
} from "./launchers.js";

const STEAM_SEARCH_URL = "https://store.steampowered.com/search/results/";
const ITCH_TOOLS_ON_SALE_URL = "https://itch.io/tools/on-sale";
const GAMERPOWER_API_URL = "https://www.gamerpower.com/api/giveaways";

const SOURCE_PRIORITY = {
  egs_api: 1,
  steam_api: 1,
  itch_tools: 2,
  gamerpower: 3
};

function decodeHtmlEntities(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCharCode(n) : "";
    });
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSteamSearchHtml(html, { contentType = "game" } = {}) {
  if (typeof html !== "string" || !html) return [];

  const items = [];
  const seen = new Set();
  const blocks = html.split(/<a\s+[^>]*class="[^"]*\bsearch_result_row\b[^"]*"/i);

  // Для восстановления атрибутов самой ссылки используем regex по исходному HTML
  const rowRe = /<a\s+([^>]*class="[^"]*\bsearch_result_row\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = rowRe.exec(html)) !== null) {
    const attrs = match[1] || "";
    const body = match[2] || "";

    // Строгая проверка: конечная цена строго 0 И скидка 100%
    const hasZeroFinalPrice =
      /data-price-final="0"/i.test(attrs) ||
      /data-price-final="0"/i.test(body);
    const hasFullDiscount =
      /data-discount="100"/i.test(body) || />\s*-100%\s*</i.test(body);

    if (!hasZeroFinalPrice || !hasFullDiscount) continue;

    // Убедимся, что нет ненулевого data-price-final в блоке самой скидки
    const blockPriceMatch = body.match(
      /class="[^"]*\bsearch_price_discount_combined\b[^"]*"[^>]*data-price-final="(\d+)"/i
    );
    if (blockPriceMatch && Number(blockPriceMatch[1]) !== 0) continue;

    const appIdAttr = attrs.match(/data-ds-appid="([^"]+)"/i);
    const hrefAttr = attrs.match(/href="([^"]+)"/i);

    let appId = "";
    if (appIdAttr && appIdAttr[1]) {
      appId = appIdAttr[1].split(",")[0].trim();
    } else if (hrefAttr && hrefAttr[1]) {
      const fromHref = hrefAttr[1].match(/\/app\/(\d+)/i);
      if (fromHref) appId = fromHref[1];
    }

    if (!/^\d+$/.test(appId)) continue;

    const key = `steam:app:${appId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const titleMatch = body.match(/<span\s+class="title"[^>]*>([\s\S]*?)<\/span>/i);
    const title = titleMatch ? stripTags(titleMatch[1]) : `Steam App ${appId}`;

    const origMatch = body.match(
      /<div\s+class="discount_original_price"[^>]*>([\s\S]*?)<\/div>/i
    );
    const originalPriceFormatted = origMatch ? stripTags(origMatch[1]) : "";

    const imgMatch = body.match(/<img[^>]+src="([^"]+)"/i);
    const rawImg = imgMatch ? decodeHtmlEntities(imgMatch[1]) : "";
    const defaultHeader = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
    const imageUrl = isSafeHttpsUrl(defaultHeader)
      ? defaultHeader
      : isSafeHttpsUrl(rawImg)
        ? rawImg
        : "";

    items.push({
      key,
      id: appId,
      namespace: "steam",
      title,
      description: "",
      slug: appId,
      url: `https://store.steampowered.com/app/${appId}/`,
      imageUrl,
      offerType: contentType.toUpperCase(),
      originalPriceFormatted,
      startDate: null,
      endDate: null,
      isMystery: false,
      claimable: true,
      launcher: "steam",
      contentType,
      source: "steam_api",
      isKeyGiveaway: false
    });
  }

  // Подавляем предупреждение о неиспользуемом blocks (может пригодиться для отладки)
  void blocks;
  return items;
}

export async function fetchSteamFreeItems({
  locale = "ru",
  country = "",
  includeSoftware = true,
  includeDlc = false,
  fetchImpl = fetch
} = {}) {
  const safeLocale = sanitizeLocale(locale);
  const safeCountry = sanitizeCountry(country);
  const lang = safeLocale === "en-US" ? "english" : "russian";

  const categories = [{ code: "998", contentType: "game" }];
  if (includeSoftware) categories.push({ code: "994", contentType: "software" });
  if (includeDlc) categories.push({ code: "21", contentType: "dlc" });

  const results = [];
  let lastError = null;
  let anySucceeded = false;

  for (const cat of categories) {
    const params = new URLSearchParams({
      query: "",
      maxprice: "free",
      specials: "1",
      category1: cat.code,
      infinite: "1",
      l: lang
    });
    if (safeCountry) {
      params.set("cc", safeCountry);
    }

    try {
      const response = await fetchImpl(`${STEAM_SEARCH_URL}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} (Steam ${cat.contentType})`);
      }
      const json = await response.json();
      anySucceeded = true;
      const parsed = parseSteamSearchHtml(json?.results_html || "", {
        contentType: cat.contentType
      });
      results.push(...parsed);
    } catch (err) {
      lastError = err;
    }
  }

  if (!anySucceeded && lastError) {
    throw lastError;
  }

  return results;
}

export function parseItchToolsHtml(html) {
  if (typeof html !== "string" || !html) return [];

  const items = [];
  const seen = new Set();
  const cellRe = /<div\b[^>]*class="[^"]*\bgame_cell\b[^"]*"[^>]*>/gi;
  const matches = [];
  let m;

  while ((m = cellRe.exec(html)) !== null) {
    matches.push({ index: m.index, tag: m[0] });
  }

  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : Math.min(html.length, start + 6000);
    const chunk = html.slice(start, end);

    // Берём только карточки со скидкой -100%
    if (!/class="[^"]*\bsale_tag\b[^"]*"[^>]*>\s*-100%\s*</i.test(chunk)) {
      continue;
    }

    const linkMatch =
      chunk.match(/<a[^>]*class="[^"]*\btitle\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i) ||
      chunk.match(/<a[^>]*class="[^"]*\bgame_link\b[^"]*"[^>]*href="([^"]+)"[^>]*>/i);

    const rawUrl = linkMatch ? decodeHtmlEntities(linkMatch[1]).trim() : "";
    if (!isSafeAllowedOpenUrl(rawUrl)) continue;

    let slug = "";
    try {
      const u = new URL(rawUrl);
      slug = `${u.hostname}${u.pathname}`.toLowerCase().replace(/\/+$/, "");
    } catch {
      continue;
    }

    const key = `itchio:tool:${slug}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let title = linkMatch && linkMatch[2] ? stripTags(linkMatch[2]) : "";
    if (!title) {
      const tMatch = chunk.match(/class="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\//i);
      title = tMatch ? stripTags(tMatch[1]) : slug;
    }

    const priceMatch = chunk.match(
      /class="[^"]*\bprice_value\b[^"]*"[^>]*>([\s\S]*?)<\//i
    );
    const originalPriceFormatted = priceMatch ? stripTags(priceMatch[1]) : "";

    const imgMatch =
      chunk.match(/data-lazy_src="([^"]+)"/i) ||
      chunk.match(/<img[^>]+src="([^"]+)"/i);
    const rawImg = imgMatch ? decodeHtmlEntities(imgMatch[1]) : "";
    const imageUrl = isSafeHttpsUrl(rawImg) ? rawImg : "";

    items.push({
      key,
      id: slug,
      namespace: "itchio",
      title,
      description: "",
      slug,
      url: rawUrl,
      imageUrl,
      offerType: "SOFTWARE",
      originalPriceFormatted,
      startDate: null,
      endDate: null,
      isMystery: false,
      claimable: true,
      launcher: "itchio",
      contentType: "software",
      source: "itch_tools",
      isKeyGiveaway: false
    });
  }

  return items;
}

export async function fetchItchFreeTools({ fetchImpl = fetch } = {}) {
  const response = await fetchImpl(ITCH_TOOLS_ON_SALE_URL, {
    method: "GET",
    cache: "no-store",
    headers: { Accept: "text/html" }
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} (itch.io tools)`);
  }
  const html = await response.text();
  return parseItchToolsHtml(html);
}

function isPcEligiblePlatform(platformsRaw) {
  const p = String(platformsRaw || "").toLowerCase();
  if (!p) return false;
  return /\b(pc|steam|gog|itch\.?io|ubisoft|uplay|origin|ea\s*app|battle\.?net|drm[- ]?free)\b/i.test(
    p
  );
}

function mapGamerPowerLauncher(platformsRaw) {
  const p = String(platformsRaw || "").toLowerCase();
  if (p.includes("steam")) return "steam";
  if (p.includes("epic games")) return "egs";
  if (p.includes("gog")) return "gog";
  if (p.includes("ubisoft") || p.includes("uplay")) return "ubisoft";
  if (p.includes("itch.io") || p.includes("itchio")) return "itchio";
  return "other";
}

function mapGamerPowerContentType(entry) {
  const type = String(entry?.type || "").toLowerCase();
  if (type === "dlc") return "dlc";
  if (type === "other") return "software";

  const haystack = `${entry?.title || ""} ${entry?.description || ""}`;
  if (
    /\b(software|utility|tool|editor|plugin|chrome\s+extension|extension|desktop\s+app|windows\s+app)\b/i.test(
      haystack
    )
  ) {
    return "software";
  }
  return "game";
}

function cleanGamerPowerTitle(rawTitle) {
  return String(rawTitle || "")
    .replace(
      /\s*\((steam|epic\s*games(\s*store)?|gog|itch\.?io|itchio|ubisoft(\s*connect)?|mobile|pc|xbox|drm[- ]?free)\)\s*/gi,
      " "
    )
    .replace(/\s*\b(key\s+giveaway|giveaway)\b\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseGamerPowerEndDate(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toUpperCase() === "N/A") return null;
  const isoCandidate = trimmed.includes("T") ? trimmed : `${trimmed.replace(" ", "T")}Z`;
  const ms = Date.parse(isoCandidate);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function parseGamerPowerGiveaways(payload) {
  if (!Array.isArray(payload)) return [];

  const items = [];
  const seen = new Set();

  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    if (String(entry.status || "").toLowerCase() !== "active") continue;
    if (!isPcEligiblePlatform(entry.platforms)) continue;

    const rawUrl = String(entry.open_giveaway_url || entry.gamerpower_url || "").trim();
    if (!isSafeAllowedOpenUrl(rawUrl)) continue;

    const launcher = mapGamerPowerLauncher(entry.platforms);
    const contentType = mapGamerPowerContentType(entry);
    const rawTitle = String(entry.title || "").trim();
    const title = cleanGamerPowerTitle(rawTitle) || rawTitle || "Giveaway";
    const isKeyGiveaway = /\b(key\s+giveaway|raffle|sweepstake|gleam)\b/i.test(rawTitle);

    const id = String(entry.id ?? "");
    if (!id) continue;
    const key = `gp:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const worth = String(entry.worth || "").trim();
    const originalPriceFormatted = worth && worth.toUpperCase() !== "N/A" ? worth : "";
    const imageUrl = isSafeHttpsUrl(entry.thumbnail)
      ? entry.thumbnail
      : isSafeHttpsUrl(entry.image)
        ? entry.image
        : "";
    const endDate = parseGamerPowerEndDate(entry.end_date);
    const supportsAuto = Boolean(LAUNCHERS[launcher]?.supportsAutoClaim);

    items.push({
      key,
      id,
      namespace: "gamerpower",
      title,
      description: String(entry.description || "").trim(),
      slug: id,
      url: rawUrl,
      imageUrl,
      offerType: String(entry.type || contentType).toUpperCase(),
      originalPriceFormatted,
      startDate: null,
      endDate,
      isMystery: false,
      claimable: Boolean(!isKeyGiveaway && supportsAuto),
      launcher,
      contentType,
      source: "gamerpower",
      isKeyGiveaway,
      platformsLabel: String(entry.platforms || "").trim()
    });
  }

  return items;
}

export async function fetchGamerPowerGiveaways({ fetchImpl = fetch } = {}) {
  const response = await fetchImpl(GAMERPOWER_API_URL, {
    method: "GET",
    cache: "no-store",
    headers: { Accept: "application/json" }
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} (GamerPower)`);
  }
  const json = await response.json();
  return parseGamerPowerGiveaways(json);
}

function dedupeItems(items) {
  const sorted = [...items].sort((a, b) => {
    const pa = SOURCE_PRIORITY[a.source] ?? 99;
    const pb = SOURCE_PRIORITY[b.source] ?? 99;
    return pa - pb;
  });

  const result = [];
  const seenKeys = new Set();
  const seenLauncherTitles = new Set();

  for (const item of sorted) {
    if (seenKeys.has(item.key)) continue;
    const normTitle = normalizeTitleForDedup(item.title);
    const ltKey = normTitle ? `${item.launcher}:${normTitle}` : "";
    if (ltKey && seenLauncherTitles.has(ltKey)) continue;

    seenKeys.add(item.key);
    if (ltKey) seenLauncherTitles.add(ltKey);
    result.push(item);
  }

  return result;
}

export async function fetchAllFreeItems(rawSettings, { fetchImpl = fetch } = {}) {
  const settings = mergeSettings(rawSettings);
  const { launchers, contentTypes, locale, country } = settings;

  const tasks = [];

  if (launchers.egs?.track) {
    tasks.push({
      id: "egs",
      label: "EGS",
      promise: fetchFreeGames({ locale, country, fetchImpl })
    });
  }

  if (launchers.steam?.track) {
    tasks.push({
      id: "steam",
      label: "Steam",
      promise: fetchSteamFreeItems({
        locale,
        country,
        includeSoftware: Boolean(contentTypes.software),
        includeDlc: Boolean(contentTypes.dlc),
        fetchImpl
      })
    });
  }

  if (launchers.itchio?.track && contentTypes.software) {
    tasks.push({
      id: "itch_tools",
      label: "itch.io",
      promise: fetchItchFreeTools({ fetchImpl })
    });
  }

  const anyGpLauncherEnabled =
    launchers.gog?.track ||
    launchers.ubisoft?.track ||
    launchers.itchio?.track ||
    launchers.other?.track ||
    launchers.steam?.track ||
    launchers.egs?.track;

  if (anyGpLauncherEnabled) {
    tasks.push({
      id: "gamerpower",
      label: "GamerPower",
      promise: fetchGamerPowerGiveaways({ fetchImpl })
    });
  }

  if (tasks.length === 0) {
    return {
      active: [],
      upcoming: [],
      providerErrors: [],
      fetchedAt: Date.now()
    };
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.promise));
  const rawActive = [];
  const rawUpcoming = [];
  const providerErrors = [];
  let succeededCount = 0;

  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    const outcome = settled[i];

    if (outcome.status === "rejected") {
      providerErrors.push({
        source: task.id,
        label: task.label,
        error: outcome.reason?.message || String(outcome.reason || "Ошибка сети")
      });
      continue;
    }

    succeededCount += 1;
    const value = outcome.value;

    if (task.id === "egs") {
      if (Array.isArray(value?.active)) rawActive.push(...value.active);
      if (Array.isArray(value?.upcoming)) rawUpcoming.push(...value.upcoming);
    } else if (Array.isArray(value)) {
      rawActive.push(...value);
    }
  }

  if (succeededCount === 0 && providerErrors.length > 0) {
    throw new Error(providerErrors.map((e) => `${e.label}: ${e.error}`).join("; "));
  }

  const filterItem = (item) => {
    const lCfg = launchers[item.launcher];
    if (!lCfg?.track) return false;
    const cType = item.contentType || "game";
    if (!contentTypes[cType]) return false;
    return true;
  };

  const attachAutoClaimFlag = (item) => {
    const launcherMeta = LAUNCHERS[item.launcher];
    const lCfg = launchers[item.launcher];
    return {
      ...item,
      autoClaimAllowed: Boolean(
        item.claimable &&
          lCfg?.autoClaim &&
          launcherMeta?.supportsAutoClaim
      )
    };
  };

  const active = dedupeItems(rawActive)
    .filter(filterItem)
    .map(attachAutoClaimFlag)
    .sort((a, b) => {
      const ea = a.endDate ? Date.parse(a.endDate) : Number.POSITIVE_INFINITY;
      const eb = b.endDate ? Date.parse(b.endDate) : Number.POSITIVE_INFINITY;
      return ea - eb;
    });

  const upcoming = dedupeItems(rawUpcoming)
    .filter(filterItem)
    .map((item) => ({ ...item, autoClaimAllowed: false }))
    .sort((a, b) => Date.parse(a.startDate || 0) - Date.parse(b.startDate || 0));

  return {
    active,
    upcoming,
    providerErrors,
    fetchedAt: Date.now()
  };
}
