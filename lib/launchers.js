export const LAUNCHERS = {
  egs: {
    id: "egs",
    name: "Epic Games Store",
    shortLabel: "EGS",
    supportsAutoClaim: true,
    color: "#0078f2"
  },
  steam: {
    id: "steam",
    name: "Steam",
    shortLabel: "Steam",
    supportsAutoClaim: true,
    color: "#1b9cfc"
  },
  gog: {
    id: "gog",
    name: "GOG",
    shortLabel: "GOG",
    supportsAutoClaim: true,
    color: "#a855f7"
  },
  ubisoft: {
    id: "ubisoft",
    name: "Ubisoft Connect",
    shortLabel: "Ubisoft",
    supportsAutoClaim: true,
    color: "#38bdf8"
  },
  itchio: {
    id: "itchio",
    name: "itch.io",
    shortLabel: "itch.io",
    supportsAutoClaim: true,
    color: "#fa5c5c"
  },
  other: {
    id: "other",
    name: "Другие (EA, Battle.net, Xbox PC, DRM-Free)",
    shortLabel: "Другие",
    supportsAutoClaim: false,
    color: "#64748b"
  }
};

export const LAUNCHER_ORDER = ["egs", "steam", "gog", "ubisoft", "itchio", "other"];

export const CONTENT_TYPES = {
  game: { id: "game", label: "Игры" },
  software: { id: "software", label: "Программы и утилиты" },
  dlc: { id: "dlc", label: "DLC и дополнения" }
};

export const CONTENT_TYPE_ORDER = ["game", "software", "dlc"];

export const DEFAULT_SETTINGS = {
  autoClaimEnabled: false,
  notificationsEnabled: true,
  openTabInBackground: true,
  closeTabAfterClaim: true,
  checkIntervalMinutes: 30,
  country: "",
  locale: "ru",
  launchers: {
    egs: { track: true, autoClaim: true },
    steam: { track: true, autoClaim: true },
    gog: { track: true, autoClaim: true },
    ubisoft: { track: true, autoClaim: true },
    itchio: { track: true, autoClaim: true },
    other: { track: true, autoClaim: false }
  },
  contentTypes: {
    game: true,
    software: true,
    dlc: false
  }
};

const SAFE_COUNTRY_RE = /^[A-Z]{2}$/;
const ALLOWED_LOCALES = new Set(["ru", "en-US"]);
const ALLOWED_INTERVALS = new Set([15, 30, 60, 180]);

const ALLOWED_OPEN_EXACT_HOSTS = new Set([
  "store.epicgames.com",
  "store.steampowered.com",
  "www.gog.com",
  "gog.com",
  "itch.io",
  "store.ubisoft.com",
  "free.ubisoft.com",
  "register.ubisoft.com",
  "www.gamerpower.com"
]);

function isItchHost(hostname) {
  return hostname === "itch.io" || hostname.endsWith(".itch.io");
}

export function sanitizeCountry(raw) {
  const val = String(raw || "").trim().toUpperCase();
  return SAFE_COUNTRY_RE.test(val) ? val : "";
}

export function sanitizeLocale(raw) {
  const val = String(raw || "").trim();
  return ALLOWED_LOCALES.has(val) ? val : "ru";
}

export function isSafeHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

export function isSafeStoreUrl(raw) {
  if (!isSafeHttpsUrl(raw)) return false;
  try {
    const u = new URL(raw);
    return u.hostname === "store.epicgames.com";
  } catch {
    return false;
  }
}

export function isSafeAllowedOpenUrl(raw) {
  if (!isSafeHttpsUrl(raw)) return false;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    return ALLOWED_OPEN_EXACT_HOSTS.has(host) || isItchHost(host);
  } catch {
    return false;
  }
}

export function isSupportedAutoClaimHost(url, launcher) {
  if (!isSafeHttpsUrl(url)) return false;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }

  // Промежуточный редирект GamerPower до попадания на сайт лаунчера
  if (host === "www.gamerpower.com" || host === "gamerpower.com") {
    return true;
  }

  switch (launcher) {
    case "egs":
      return (
        host === "store.epicgames.com" ||
        host === "payment-website-pci.ol.epicgames.com"
      );
    case "steam":
      return host === "store.steampowered.com";
    case "gog":
      return host === "www.gog.com" || host === "gog.com";
    case "itchio":
      return isItchHost(host);
    case "ubisoft":
      return (
        host === "store.ubisoft.com" ||
        host === "free.ubisoft.com" ||
        host === "register.ubisoft.com"
      );
    default:
      return false;
  }
}

export function isLoginUrl(url) {
  if (typeof url !== "string" || !url) return false;
  return (
    /epicgames\.com\/id\/(login|register|authorize)/i.test(url) ||
    /accounts\.epicgames\.com/i.test(url) ||
    /store\.steampowered\.com\/login/i.test(url) ||
    /steamcommunity\.com\/login/i.test(url) ||
    /auth\.gog\.com/i.test(url) ||
    /login\.gog\.com/i.test(url) ||
    /itch\.io\/login/i.test(url) ||
    /connect\.ubisoft\.com\/login/i.test(url) ||
    /account\.ubisoft\.com/i.test(url)
  );
}

export function mergeSettings(stored) {
  const src = stored && typeof stored === "object" ? stored : {};
  const srcLaunchers =
    src.launchers && typeof src.launchers === "object" ? src.launchers : {};
  const srcContentTypes =
    src.contentTypes && typeof src.contentTypes === "object"
      ? src.contentTypes
      : {};

  const launchers = {};
  for (const id of LAUNCHER_ORDER) {
    const def = DEFAULT_SETTINGS.launchers[id];
    const entry =
      srcLaunchers[id] && typeof srcLaunchers[id] === "object"
        ? srcLaunchers[id]
        : {};
    const supportsAuto = Boolean(LAUNCHERS[id]?.supportsAutoClaim);
    launchers[id] = {
      track: typeof entry.track === "boolean" ? entry.track : def.track,
      autoClaim: supportsAuto
        ? typeof entry.autoClaim === "boolean"
          ? entry.autoClaim
          : def.autoClaim
        : false
    };
  }

  const contentTypes = {};
  for (const typeId of CONTENT_TYPE_ORDER) {
    contentTypes[typeId] =
      typeof srcContentTypes[typeId] === "boolean"
        ? srcContentTypes[typeId]
        : DEFAULT_SETTINGS.contentTypes[typeId];
  }

  const interval = Number(src.checkIntervalMinutes);

  return {
    autoClaimEnabled:
      typeof src.autoClaimEnabled === "boolean"
        ? src.autoClaimEnabled
        : DEFAULT_SETTINGS.autoClaimEnabled,
    notificationsEnabled:
      typeof src.notificationsEnabled === "boolean"
        ? src.notificationsEnabled
        : DEFAULT_SETTINGS.notificationsEnabled,
    openTabInBackground:
      typeof src.openTabInBackground === "boolean"
        ? src.openTabInBackground
        : DEFAULT_SETTINGS.openTabInBackground,
    closeTabAfterClaim:
      typeof src.closeTabAfterClaim === "boolean"
        ? src.closeTabAfterClaim
        : DEFAULT_SETTINGS.closeTabAfterClaim,
    checkIntervalMinutes: ALLOWED_INTERVALS.has(interval)
      ? interval
      : DEFAULT_SETTINGS.checkIntervalMinutes,
    country: sanitizeCountry(src.country),
    locale: sanitizeLocale(src.locale),
    launchers,
    contentTypes
  };
}

export function sanitizeSettingsPatch(rawPatch, currentSettings = DEFAULT_SETTINGS) {
  if (!rawPatch || typeof rawPatch !== "object") return {};
  const base = mergeSettings(currentSettings);
  const clean = {};

  if (typeof rawPatch.autoClaimEnabled === "boolean") {
    clean.autoClaimEnabled = rawPatch.autoClaimEnabled;
  }
  if (typeof rawPatch.notificationsEnabled === "boolean") {
    clean.notificationsEnabled = rawPatch.notificationsEnabled;
  }
  if (typeof rawPatch.openTabInBackground === "boolean") {
    clean.openTabInBackground = rawPatch.openTabInBackground;
  }
  if (typeof rawPatch.closeTabAfterClaim === "boolean") {
    clean.closeTabAfterClaim = rawPatch.closeTabAfterClaim;
  }
  if (rawPatch.checkIntervalMinutes !== undefined) {
    const mins = Number(rawPatch.checkIntervalMinutes);
    if (ALLOWED_INTERVALS.has(mins)) {
      clean.checkIntervalMinutes = mins;
    }
  }
  if (rawPatch.country !== undefined) {
    clean.country = sanitizeCountry(rawPatch.country);
  }
  if (rawPatch.locale !== undefined) {
    clean.locale = sanitizeLocale(rawPatch.locale);
  }

  if (rawPatch.launchers && typeof rawPatch.launchers === "object") {
    const nextLaunchers = { ...base.launchers };
    let changed = false;
    for (const id of LAUNCHER_ORDER) {
      const entry = rawPatch.launchers[id];
      if (!entry || typeof entry !== "object") continue;
      const supportsAuto = Boolean(LAUNCHERS[id]?.supportsAutoClaim);
      const updated = { ...nextLaunchers[id] };
      if (typeof entry.track === "boolean") {
        updated.track = entry.track;
        changed = true;
      }
      if (typeof entry.autoClaim === "boolean") {
        updated.autoClaim = supportsAuto ? entry.autoClaim : false;
        changed = true;
      }
      if (!supportsAuto) {
        updated.autoClaim = false;
      }
      nextLaunchers[id] = updated;
    }
    if (changed) {
      clean.launchers = nextLaunchers;
    }
  }

  if (rawPatch.contentTypes && typeof rawPatch.contentTypes === "object") {
    const nextTypes = { ...base.contentTypes };
    let changed = false;
    for (const typeId of CONTENT_TYPE_ORDER) {
      if (typeof rawPatch.contentTypes[typeId] === "boolean") {
        nextTypes[typeId] = rawPatch.contentTypes[typeId];
        changed = true;
      }
    }
    if (changed) {
      clean.contentTypes = nextTypes;
    }
  }

  return clean;
}

export function normalizeTitleForDedup(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/\((steam|epic\s*games(\s*store)?|gog|itch\.?io|ubisoft(\s*connect)?|mobile|pc|xbox|drm[- ]?free)\)/gi, " ")
    .replace(/\b(key\s+giveaway|giveaway|free\s+to\s+keep)\b/gi, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
