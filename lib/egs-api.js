import {
  DEFAULT_SETTINGS,
  isSafeHttpsUrl,
  isSafeStoreUrl,
  sanitizeCountry,
  sanitizeLocale
} from "./launchers.js";

export {
  DEFAULT_SETTINGS,
  isSafeHttpsUrl,
  isSafeStoreUrl,
  sanitizeCountry,
  sanitizeLocale
};

const API_ENDPOINTS = [
  "https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions",
  "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions"
];

const INVALID_SLUGS = new Set(["", "[]", "null", "undefined", "free-games"]);
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,160}$/i;

function detectEgsContentType(element) {
  const offerType = String(element?.offerType || "").toUpperCase();
  if (offerType === "ADD_ON" || offerType === "DLC") {
    return "dlc";
  }

  const categories = Array.isArray(element?.categories)
    ? element.categories.map((c) => String(c?.path || "").toLowerCase())
    : [];

  const hasGames = categories.some((p) => p === "games" || p.startsWith("games/"));
  const hasSoftware = categories.some(
    (p) =>
      p === "software" ||
      p.startsWith("software/") ||
      p === "engines" ||
      p.startsWith("engines/") ||
      p === "tools" ||
      p.startsWith("tools/")
  );

  if (hasSoftware && !hasGames) {
    return "software";
  }
  return "game";
}

export function normalizeSlug(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/home$/i, "")
    .replace(/\/+$/, "");

  if (
    !cleaned ||
    INVALID_SLUGS.has(cleaned.toLowerCase()) ||
    cleaned.includes("..") ||
    !SAFE_SLUG_RE.test(cleaned)
  ) {
    return "";
  }
  return cleaned;
}

export function extractGameSlug(element) {
  const catalogMappings = element?.catalogNs?.mappings;
  if (Array.isArray(catalogMappings) && catalogMappings.length > 0) {
    const productHome = catalogMappings.find(
      (m) => m?.pageType === "productHome" && normalizeSlug(m?.pageSlug)
    );
    if (productHome) return normalizeSlug(productHome.pageSlug);

    const anyMapping = catalogMappings.find((m) => normalizeSlug(m?.pageSlug));
    if (anyMapping) return normalizeSlug(anyMapping.pageSlug);
  }

  const offerMappings = element?.offerMappings;
  if (Array.isArray(offerMappings) && offerMappings.length > 0) {
    const anyOfferMapping = offerMappings.find((m) => normalizeSlug(m?.pageSlug));
    if (anyOfferMapping) return normalizeSlug(anyOfferMapping.pageSlug);
  }

  const fromProductSlug = normalizeSlug(element?.productSlug);
  if (fromProductSlug) return fromProductSlug;

  const attrs = element?.customAttributes;
  if (Array.isArray(attrs)) {
    const slugAttr = attrs.find((a) => a?.key === "com.epicgames.app.productSlug");
    const fromAttr = normalizeSlug(slugAttr?.value);
    if (fromAttr) return fromAttr;
  }

  const fromUrlSlug = normalizeSlug(element?.urlSlug);
  if (fromUrlSlug && !/mysterygame/i.test(fromUrlSlug)) {
    return fromUrlSlug;
  }

  return "";
}

export function extractImageUrl(element) {
  const images = Array.isArray(element?.keyImages) ? element.keyImages : [];
  const preferredOrder = [
    "OfferImageWide",
    "DieselStoreFrontWide",
    "FeaturedMedia",
    "Thumbnail",
    "OfferImageTall",
    "DieselStoreFrontTall",
    "VaultClosed"
  ];

  for (const type of preferredOrder) {
    const match = images.find((img) => img?.type === type && isSafeHttpsUrl(img?.url));
    if (match) return match.url;
  }

  const fallback = images.find((img) => isSafeHttpsUrl(img?.url));
  return fallback ? fallback.url : "";
}

function getLocalePath(locale) {
  const safe = sanitizeLocale(locale);
  return safe === "en-US" ? "en-US" : "ru";
}

export function buildStoreUrl(element, slug, locale = "ru") {
  const localePath = getLocalePath(locale);
  const safeSlug = normalizeSlug(slug);
  if (!safeSlug) {
    return `https://store.epicgames.com/${localePath}/free-games`;
  }
  const offerType = String(element?.offerType || "").toUpperCase();
  const section = offerType === "BUNDLE" ? "bundles" : "p";
  return `https://store.epicgames.com/${localePath}/${section}/${encodeURIComponent(safeSlug)}`;
}

function isFreeOffer(promoOffer) {
  if (!promoOffer) return false;
  const setting = promoOffer.discountSetting;
  if (!setting) return false;
  if (setting.discountType === "PERCENTAGE" && Number(setting.discountPercentage) === 0) {
    return true;
  }
  return false;
}

function flattenPromoGroups(groups) {
  if (!Array.isArray(groups)) return [];
  const result = [];
  for (const group of groups) {
    if (Array.isArray(group?.promotionalOffers)) {
      for (const offer of group.promotionalOffers) {
        result.push(offer);
      }
    }
  }
  return result;
}

function isMysteryPlaceholder(element, slug) {
  const title = String(element?.title || "");
  if (!slug && /mystery\s*game/i.test(title)) {
    return true;
  }
  return false;
}

export function makeGameKey(element, slug) {
  const id = element?.id ? String(element.id) : "";
  const ns = element?.namespace ? String(element.namespace) : "";
  if (slug) return `slug:${slug.toLowerCase()}`;
  if (id && ns) return `id:${ns}:${id}`;
  if (id) return `id:${id}`;
  return `title:${String(element?.title || "unknown").toLowerCase()}`;
}

export function parseFreeGamesPayload(payload, { now = Date.now(), locale = "ru" } = {}) {
  const elements = payload?.data?.Catalog?.searchStore?.elements;
  if (!Array.isArray(elements)) {
    return { active: [], upcoming: [] };
  }

  const active = [];
  const upcoming = [];
  const seenActive = new Set();
  const seenUpcoming = new Set();

  for (const el of elements) {
    if (!el || typeof el !== "object") continue;

    const slug = extractGameSlug(el);
    const key = makeGameKey(el, slug);
    const title = String(el.title || "Без названия").trim();
    const imageUrl = extractImageUrl(el);
    const url = buildStoreUrl(el, slug, locale);
    const mystery = isMysteryPlaceholder(el, slug);
    const contentType = detectEgsContentType(el);
    const originalPriceFormatted = el?.price?.totalPrice?.fmtPrice?.originalPrice || "";
    const discountPrice = Number(el?.price?.totalPrice?.discountPrice ?? NaN);
    const originalPrice = Number(el?.price?.totalPrice?.originalPrice ?? NaN);

    const activePromos = flattenPromoGroups(el?.promotions?.promotionalOffers);
    const upcomingPromos = flattenPromoGroups(el?.promotions?.upcomingPromotionalOffers);

    // 1. Проверка активной раздачи прямо сейчас
    const currentFreePromo = activePromos.find((offer) => {
      if (!isFreeOffer(offer)) return false;
      const startMs = Date.parse(offer.startDate);
      const endMs = Date.parse(offer.endDate);
      if (Number.isNaN(startMs) || Number.isNaN(endMs)) return false;
      return startMs <= now && now < endMs;
    });

    const isZeroPricePromo =
      currentFreePromo &&
      (discountPrice === 0 || Number.isNaN(discountPrice));

    // Некоторые обычные бесплатные раздачи имеют activePromos и discountPrice === 0 при originalPrice > 0
    const isDiscountedToFreeNow =
      !currentFreePromo &&
      activePromos.length > 0 &&
      discountPrice === 0 &&
      originalPrice > 0;

    if (isZeroPricePromo || isDiscountedToFreeNow) {
      const promoRef = currentFreePromo || activePromos[0];
      if (!seenActive.has(key)) {
        seenActive.add(key);
        active.push({
          key,
          id: el.id || "",
          namespace: el.namespace || "",
          title,
          description: String(el.description || "").trim(),
          slug,
          url,
          imageUrl,
          offerType: el.offerType || "",
          originalPriceFormatted:
            originalPrice > 0 && originalPriceFormatted && originalPriceFormatted !== "0"
              ? originalPriceFormatted
              : "",
          startDate: promoRef?.startDate || null,
          endDate: promoRef?.endDate || null,
          isMystery: mystery,
          claimable: Boolean(slug) && !mystery,
          launcher: "egs",
          contentType,
          source: "egs_api",
          isKeyGiveaway: false
        });
      }
      continue;
    }

    // 2. Проверка предстоящей раздачи
    const nextFreePromo = upcomingPromos.find((offer) => {
      if (!isFreeOffer(offer)) return false;
      const startMs = Date.parse(offer.startDate);
      return !Number.isNaN(startMs) && startMs >= now;
    });

    if (nextFreePromo && !seenUpcoming.has(key)) {
      seenUpcoming.add(key);
      upcoming.push({
        key,
        id: el.id || "",
        namespace: el.namespace || "",
        title,
        description: String(el.description || "").trim(),
        slug,
        url,
        imageUrl,
        offerType: el.offerType || "",
        originalPriceFormatted:
          originalPrice > 0 && originalPriceFormatted && originalPriceFormatted !== "0"
            ? originalPriceFormatted
            : "",
        startDate: nextFreePromo.startDate || null,
        endDate: nextFreePromo.endDate || null,
        isMystery: mystery,
        claimable: false,
        launcher: "egs",
        contentType,
        source: "egs_api",
        isKeyGiveaway: false
      });
    }
  }

  active.sort((a, b) => Date.parse(a.endDate || 0) - Date.parse(b.endDate || 0));
  upcoming.sort((a, b) => Date.parse(a.startDate || 0) - Date.parse(b.startDate || 0));

  return { active, upcoming };
}

export function buildFeedUrl(baseUrl, { locale = "ru", country = "" } = {}) {
  const params = new URLSearchParams();
  const safeLocale = sanitizeLocale(locale);
  const safeCountry = sanitizeCountry(country);
  if (safeLocale) params.set("locale", safeLocale);
  if (safeCountry) {
    params.set("country", safeCountry);
    params.set("allowCountries", safeCountry);
  }
  return `${baseUrl}?${params.toString()}`;
}

export async function fetchFreeGames({ locale = "ru", country = "", fetchImpl = fetch } = {}) {
  let lastError = null;

  for (const endpoint of API_ENDPOINTS) {
    const url = buildFeedUrl(endpoint, { locale, country });
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json"
        }
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} (${endpoint})`);
      }

      const json = await response.json();
      const parsed = parseFreeGamesPayload(json, { locale });
      return {
        ...parsed,
        fetchedAt: Date.now(),
        endpoint
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error("Не удалось получить список бесплатных игр EGS");
}
