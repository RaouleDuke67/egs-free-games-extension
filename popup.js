import {
  CONTENT_TYPES,
  CONTENT_TYPE_ORDER,
  LAUNCHERS,
  LAUNCHER_ORDER,
  isSafeAllowedOpenUrl,
  isSafeHttpsUrl,
  mergeSettings
} from "./lib/launchers.js";

const els = {
  lastChecked: document.getElementById("lastChecked"),
  refreshBtn: document.getElementById("refreshBtn"),
  autoClaimToggle: document.getElementById("autoClaimToggle"),
  claimAllRow: document.getElementById("claimAllRow"),
  claimAllBtn: document.getElementById("claimAllBtn"),
  unclaimedCount: document.getElementById("unclaimedCount"),
  statusBanner: document.getElementById("statusBanner"),
  statusTitle: document.getElementById("statusTitle"),
  statusDesc: document.getElementById("statusDesc"),
  focusTabBtn: document.getElementById("focusTabBtn"),
  stopClaimBtn: document.getElementById("stopClaimBtn"),
  errorBanner: document.getElementById("errorBanner"),
  warnBanner: document.getElementById("warnBanner"),
  tipsCard: document.getElementById("tipsCard"),
  toggleTipsBtn: document.getElementById("toggleTipsBtn"),
  launcherChips: document.getElementById("launcherChips"),
  activeCounter: document.getElementById("activeCounter"),
  upcomingCounter: document.getElementById("upcomingCounter"),
  activeList: document.getElementById("activeList"),
  upcomingList: document.getElementById("upcomingList"),
  launcherSettingsList: document.getElementById("launcherSettingsList"),
  contentTypeSettingsList: document.getElementById("contentTypeSettingsList"),
  notificationsToggle: document.getElementById("notificationsToggle"),
  backgroundTabToggle: document.getElementById("backgroundTabToggle"),
  closeTabToggle: document.getElementById("closeTabToggle"),
  intervalSelect: document.getElementById("intervalSelect"),
  countrySelect: document.getElementById("countrySelect"),
  localeSelect: document.getElementById("localeSelect"),
  clearMarksBtn: document.getElementById("clearMarksBtn"),
  logList: document.getElementById("logList"),
  tabButtons: Array.from(document.querySelectorAll(".tab")),
  tabGames: document.getElementById("tabGames"),
  tabSettings: document.getElementById("tabSettings")
};

let selectedLauncherFilter = "all";
let lastState = null;

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false });
    });
  });
}

function formatDateTime(isoOrMs) {
  if (!isoOrMs) return "—";
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatTimeRemaining(endIso) {
  if (!endIso) return "";
  const diffMs = Date.parse(endIso) - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return "заканчивается";
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return `осталось ${days} дн. ${hours} ч.`;
  if (hours > 0) return `осталось ${hours} ч. ${mins} мин.`;
  return `осталось ${mins} мин.`;
}

function formatLogTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function renderLauncherChips(settings, activeGames) {
  const counts = new Map();
  for (const g of activeGames) {
    const lid = g.launcher || "other";
    counts.set(lid, (counts.get(lid) || 0) + 1);
  }

  const enabledLaunchers = LAUNCHER_ORDER.filter(
    (id) => settings.launchers?.[id]?.track || counts.has(id)
  );

  if (
    selectedLauncherFilter !== "all" &&
    !enabledLaunchers.includes(selectedLauncherFilter)
  ) {
    selectedLauncherFilter = "all";
  }

  els.launcherChips.innerHTML = "";

  const makeChip = (id, label, count) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `chip ${selectedLauncherFilter === id ? "active" : ""}`;
    const txt = document.createElement("span");
    txt.textContent = label;
    btn.appendChild(txt);
    if (count > 0 || id === "all") {
      const cnt = document.createElement("span");
      cnt.className = "chip-count";
      cnt.textContent = String(count);
      btn.appendChild(cnt);
    }
    btn.addEventListener("click", () => {
      selectedLauncherFilter = id;
      if (lastState) render(lastState);
    });
    return btn;
  };

  els.launcherChips.appendChild(makeChip("all", "Все", activeGames.length));
  for (const id of enabledLaunchers) {
    const meta = LAUNCHERS[id];
    const count = counts.get(id) || 0;
    if (count === 0 && !settings.launchers?.[id]?.track) continue;
    els.launcherChips.appendChild(makeChip(id, meta.shortLabel, count));
  }
}

function renderLauncherSettings(settings) {
  els.launcherSettingsList.innerHTML = "";
  for (const id of LAUNCHER_ORDER) {
    const meta = LAUNCHERS[id];
    const cfg = settings.launchers[id];

    const row = document.createElement("div");
    row.className = "launcher-row";

    const nameCell = document.createElement("div");
    nameCell.className = "launcher-name-cell";

    const dot = document.createElement("span");
    dot.className = "launcher-dot";
    dot.style.background = meta.color;
    nameCell.appendChild(dot);

    const labelWrap = document.createElement("div");
    labelWrap.className = "setting-item-wrap";
    labelWrap.style.minWidth = "0";

    const label = document.createElement("span");
    label.className = "launcher-label";
    label.textContent = meta.name;
    label.title = meta.name;
    labelWrap.appendChild(label);

    if (id === "egs") {
      const hint = document.createElement("div");
      hint.className = "setting-hint";
      hint.textContent = "Нужен VPN и регион аккаунта не РФ";
      labelWrap.appendChild(hint);
    }

    nameCell.appendChild(labelWrap);
    row.appendChild(nameCell);

    const trackCell = document.createElement("label");
    trackCell.className = "col-check";
    const trackCb = document.createElement("input");
    trackCb.type = "checkbox";
    trackCb.checked = Boolean(cfg.track);
    trackCb.setAttribute("aria-label", `Отслеживать ${meta.name}`);
    trackCb.addEventListener("change", () => {
      patchSettings({
        launchers: {
          [id]: { track: trackCb.checked }
        }
      });
    });
    trackCell.appendChild(trackCb);
    row.appendChild(trackCell);

    const autoCell = document.createElement("label");
    autoCell.className = "col-check";
    if (meta.supportsAutoClaim) {
      const autoCb = document.createElement("input");
      autoCb.type = "checkbox";
      autoCb.checked = Boolean(cfg.autoClaim);
      autoCb.disabled = !cfg.track;
      autoCb.setAttribute("aria-label", `Автозабор для ${meta.name}`);
      autoCb.addEventListener("change", () => {
        patchSettings({
          launchers: {
            [id]: { autoClaim: autoCb.checked }
          }
        });
      });
      autoCell.appendChild(autoCb);
    } else {
      autoCell.textContent = "—";
      autoCell.title = "Для этого источника поддерживается только трекинг";
    }
    row.appendChild(autoCell);

    els.launcherSettingsList.appendChild(row);
  }
}

function renderContentTypeSettings(settings) {
  els.contentTypeSettingsList.innerHTML = "";
  for (const typeId of CONTENT_TYPE_ORDER) {
    const meta = CONTENT_TYPES[typeId];
    const wrap = document.createElement("div");
    wrap.className = "setting-item-wrap";

    const row = document.createElement("label");
    row.className = "setting-row";

    const span = document.createElement("span");
    span.textContent = meta.label;
    row.appendChild(span);

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = Boolean(settings.contentTypes[typeId]);
    cb.addEventListener("change", () => {
      patchSettings({
        contentTypes: {
          [typeId]: cb.checked
        }
      });
    });
    row.appendChild(cb);
    wrap.appendChild(row);

    if (typeId === "dlc") {
      const hint = document.createElement("div");
      hint.className = "setting-hint";
      hint.textContent = "В Steam не все дополнения можно забрать — порой нужна основная игра";
      wrap.appendChild(hint);
    }

    els.contentTypeSettingsList.appendChild(wrap);
  }
}

function createGameCard(game, { isUpcoming, claimedInfo, claimState }) {
  const card = document.createElement("article");
  card.className = "game-card";

  const launcherId = game.launcher || "egs";
  const launcherMeta = LAUNCHERS[launcherId] || LAUNCHERS.other;

  const coverWrap = document.createElement("div");
  coverWrap.className = "game-cover-wrap";

  if (isSafeHttpsUrl(game.imageUrl)) {
    const img = document.createElement("img");
    img.className = "game-cover";
    img.src = game.imageUrl;
    img.alt = game.title;
    img.loading = "lazy";
    coverWrap.appendChild(img);
  }

  const leftBadges = document.createElement("div");
  leftBadges.className = "badge-group-left";

  const badge = document.createElement("span");
  badge.className = "game-badge";

  const isRunningThis =
    claimState.status !== "idle" && claimState.currentGameKey === game.key;

  if (isUpcoming) {
    badge.classList.add("upcoming");
    badge.textContent = game.isMystery ? "Тайная игра" : "Скоро";
  } else if (isRunningThis) {
    badge.classList.add("running");
    badge.textContent = claimState.status === "running" ? "Забираю…" : "Ждёт тебя";
  } else if (claimedInfo) {
    badge.classList.add("claimed");
    badge.textContent = "✓ Забрана";
  } else if (game.isKeyGiveaway) {
    badge.classList.add("key-badge");
    badge.textContent = "Ключ";
  } else {
    badge.classList.add("new");
    badge.textContent = "Бесплатно";
  }
  leftBadges.appendChild(badge);

  if (game.contentType === "software" || game.contentType === "dlc") {
    const typeBadge = document.createElement("span");
    typeBadge.className = "game-badge type-badge";
    typeBadge.textContent = game.contentType === "software" ? "Программа" : "DLC";
    leftBadges.appendChild(typeBadge);
  }

  coverWrap.appendChild(leftBadges);

  const launcherBadge = document.createElement("span");
  launcherBadge.className = "game-badge top-right";
  launcherBadge.style.background = launcherMeta.color;
  launcherBadge.textContent = launcherMeta.shortLabel;
  coverWrap.appendChild(launcherBadge);

  card.appendChild(coverWrap);

  const body = document.createElement("div");
  body.className = "game-body";

  const titleRow = document.createElement("div");
  titleRow.className = "game-title-row";

  const titleEl = document.createElement("div");
  titleEl.className = "game-title";
  titleEl.textContent = game.title;
  titleRow.appendChild(titleEl);

  if (game.originalPriceFormatted) {
    const price = document.createElement("span");
    price.className = "price-tag";
    price.textContent = game.originalPriceFormatted;
    titleRow.appendChild(price);
  }
  body.appendChild(titleRow);

  const meta = document.createElement("div");
  meta.className = "game-meta";
  if (isUpcoming) {
    meta.textContent = `Старт: ${formatDateTime(game.startDate)}`;
  } else if (game.endDate) {
    const left = formatTimeRemaining(game.endDate);
    meta.textContent = `До ${formatDateTime(game.endDate)}${left ? ` (${left})` : ""}`;
  } else {
    meta.textContent = game.platformsLabel || launcherMeta.name;
  }
  body.appendChild(meta);

  const actions = document.createElement("div");
  actions.className = "game-actions";

  if (!isUpcoming && game.claimable) {
    const claimBtn = document.createElement("button");
    claimBtn.className = "btn btn-primary btn-grow";
    if (claimedInfo) {
      claimBtn.textContent = "Уже забрана";
      claimBtn.disabled = true;
    } else if (isRunningThis) {
      claimBtn.textContent =
        claimState.status === "running" ? "В процессе…" : "Открыть вкладку";
      claimBtn.addEventListener("click", () => {
        sendMessage({ type: "FOCUS_ACTIVE_TAB" });
      });
    } else {
      claimBtn.textContent = "Забрать автоматически";
      claimBtn.addEventListener("click", async () => {
        claimBtn.disabled = true;
        const res = await sendMessage({ type: "START_CLAIM_ONE", gameKey: game.key });
        if (res?.state) render(res.state);
        if (!res?.started) claimBtn.disabled = false;
      });
    }
    actions.appendChild(claimBtn);
  }

  const openBtn = document.createElement("button");
  openBtn.className =
    isUpcoming || !game.claimable ? "btn btn-secondary btn-grow" : "btn btn-secondary";
  openBtn.textContent = "Открыть";
  openBtn.addEventListener("click", () => {
    if (isSafeAllowedOpenUrl(game.url)) {
      chrome.tabs.create({ url: game.url, active: true });
    }
  });
  actions.appendChild(openBtn);

  if (!isUpcoming) {
    const markBtn = document.createElement("button");
    markBtn.className = `btn btn-secondary btn-check ${claimedInfo ? "is-claimed" : ""}`;
    markBtn.title = claimedInfo
      ? "Снять отметку «Забрана»"
      : "Отметить вручную как забранную";
    markBtn.textContent = "✓";
    markBtn.addEventListener("click", async () => {
      const res = await sendMessage({ type: "TOGGLE_CLAIMED_MARK", gameKey: game.key });
      if (res?.state) render(res.state);
    });
    actions.appendChild(markBtn);
  }

  body.appendChild(actions);
  card.appendChild(body);
  return card;
}

function render(state) {
  if (!state) return;
  lastState = state;
  const settings = mergeSettings(state.settings);
  const { games, claimed, claimState, logs } = state;

  // Время проверки
  els.lastChecked.textContent = games.lastCheckedAt
    ? `Обновлено: ${formatDateTime(games.lastCheckedAt)}`
    : "Ещё не проверялось";

  // Общая ошибка API
  if (games.lastError) {
    els.errorBanner.textContent = `Ошибка API: ${games.lastError}`;
    els.errorBanner.classList.remove("hidden");
  } else {
    els.errorBanner.classList.add("hidden");
  }

  // Частичные ошибки отдельных источников
  const pErrs = Array.isArray(games.providerErrors) ? games.providerErrors : [];
  if (!games.lastError && pErrs.length > 0) {
    els.warnBanner.textContent =
      `Временно не ответили: ${pErrs.map((e) => e.label).join(", ")}. Остальные источники работают.`;
    els.warnBanner.classList.remove("hidden");
  } else {
    els.warnBanner.classList.add("hidden");
  }

  // Тумблер и настройки
  els.autoClaimToggle.checked = Boolean(settings.autoClaimEnabled);
  els.notificationsToggle.checked = Boolean(settings.notificationsEnabled);
  els.backgroundTabToggle.checked = Boolean(settings.openTabInBackground);
  els.closeTabToggle.checked = Boolean(settings.closeTabAfterClaim);
  els.intervalSelect.value = String(settings.checkIntervalMinutes || 30);
  els.countrySelect.value = settings.country || "";
  els.localeSelect.value = settings.locale || "ru";

  renderLauncherSettings(settings);
  renderContentTypeSettings(settings);

  // Баннер автоматизации
  if (claimState.status && claimState.status !== "idle") {
    els.statusBanner.classList.remove("hidden");
    const isPaused = claimState.status.startsWith("paused_");
    els.statusBanner.classList.toggle("warn", isPaused);
    const lLabel = LAUNCHERS[claimState.currentLauncher]?.shortLabel || "";
    const prefix = lLabel ? ` (${lLabel})` : "";

    if (claimState.status === "running") {
      els.statusTitle.textContent = `Забираю${prefix}: ${claimState.currentGameTitle || "раздачу"}`;
      els.statusDesc.textContent = claimState.step || claimState.message || "Работаю во вкладке…";
    } else if (claimState.status === "paused_captcha") {
      els.statusTitle.textContent = `Нужно пройти капчу${prefix}`;
      els.statusDesc.textContent = claimState.message || "Открой вкладку и пройди проверку.";
    } else if (claimState.status === "paused_login") {
      els.statusTitle.textContent = `Нужен вход${prefix}`;
      els.statusDesc.textContent = claimState.message || "Войди в аккаунт в открытой вкладке.";
    } else {
      els.statusTitle.textContent = `Нужна проверка вручную${prefix}`;
      els.statusDesc.textContent = claimState.message || claimState.step || "Проверь открытую вкладку.";
    }
  } else {
    els.statusBanner.classList.add("hidden");
  }

  // Фильтр по лаунчерам
  const allActive = Array.isArray(games.active) ? games.active : [];
  const allUpcoming = Array.isArray(games.upcoming) ? games.upcoming : [];

  renderLauncherChips(settings, allActive);

  const activeGames =
    selectedLauncherFilter === "all"
      ? allActive
      : allActive.filter((g) => (g.launcher || "other") === selectedLauncherFilter);
  const upcomingGames =
    selectedLauncherFilter === "all"
      ? allUpcoming
      : allUpcoming.filter((g) => (g.launcher || "egs") === selectedLauncherFilter);

  const unclaimedAuto = allActive.filter((g) => g.autoClaimAllowed && !claimed[g.key]);
  els.unclaimedCount.textContent = String(unclaimedAuto.length);
  els.claimAllRow.classList.toggle(
    "hidden",
    unclaimedAuto.length === 0 || claimState.status === "running"
  );

  els.activeCounter.textContent = String(activeGames.length);
  els.upcomingCounter.textContent = String(upcomingGames.length);

  els.activeList.innerHTML = "";
  if (activeGames.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Подходящих активных бесплатных раздач не найдено.";
    els.activeList.appendChild(empty);
  } else {
    for (const game of activeGames) {
      els.activeList.appendChild(
        createGameCard(game, {
          isUpcoming: false,
          claimedInfo: claimed[game.key] || null,
          claimState
        })
      );
    }
  }

  els.upcomingList.innerHTML = "";
  if (upcomingGames.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Пока нет анонсированных раздач.";
    els.upcomingList.appendChild(empty);
  } else {
    for (const game of upcomingGames) {
      els.upcomingList.appendChild(
        createGameCard(game, {
          isUpcoming: true,
          claimedInfo: null,
          claimState
        })
      );
    }
  }

  // Журнал
  els.logList.innerHTML = "";
  const logEntries = Array.isArray(logs) ? logs.slice(0, 25) : [];
  if (logEntries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Событий пока нет.";
    els.logList.appendChild(empty);
  } else {
    for (const item of logEntries) {
      const row = document.createElement("div");
      row.className = `log-item ${item.level || "info"}`;
      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = formatLogTime(item.ts);
      const msg = document.createElement("span");
      msg.className = "log-msg";
      msg.textContent = item.text;
      row.appendChild(time);
      row.appendChild(msg);
      els.logList.appendChild(row);
    }
  }
}

async function loadState() {
  const res = await sendMessage({ type: "GET_STATE" });
  if (res?.ok && res.state) {
    render(res.state);
    if (!res.state.games?.lastCheckedAt) {
      await triggerRefresh();
    }
  }
}

async function triggerRefresh() {
  els.refreshBtn.classList.add("spinning");
  els.refreshBtn.disabled = true;
  try {
    const res = await sendMessage({ type: "REFRESH_NOW" });
    if (res?.state) render(res.state);
  } finally {
    els.refreshBtn.classList.remove("spinning");
    els.refreshBtn.disabled = false;
  }
}

async function patchSettings(patch) {
  const res = await sendMessage({ type: "UPDATE_SETTINGS", patch });
  if (res?.state) render(res.state);
}

// События UI
els.refreshBtn.addEventListener("click", triggerRefresh);

els.autoClaimToggle.addEventListener("change", () => {
  patchSettings({ autoClaimEnabled: els.autoClaimToggle.checked });
});

els.claimAllBtn.addEventListener("click", async () => {
  els.claimAllBtn.disabled = true;
  const res = await sendMessage({ type: "START_CLAIM_ALL" });
  els.claimAllBtn.disabled = false;
  if (res?.state) render(res.state);
});

els.focusTabBtn.addEventListener("click", () => {
  sendMessage({ type: "FOCUS_ACTIVE_TAB" });
});

els.stopClaimBtn.addEventListener("click", async () => {
  const res = await sendMessage({ type: "STOP_CLAIM", closeTab: false });
  if (res?.state) render(res.state);
});

els.notificationsToggle.addEventListener("change", () => {
  patchSettings({ notificationsEnabled: els.notificationsToggle.checked });
});

els.backgroundTabToggle.addEventListener("change", () => {
  patchSettings({ openTabInBackground: els.backgroundTabToggle.checked });
});

els.closeTabToggle.addEventListener("change", () => {
  patchSettings({ closeTabAfterClaim: els.closeTabToggle.checked });
});

els.intervalSelect.addEventListener("change", () => {
  patchSettings({ checkIntervalMinutes: Number(els.intervalSelect.value) });
});

els.countrySelect.addEventListener("change", () => {
  patchSettings({ country: els.countrySelect.value });
});

els.localeSelect.addEventListener("change", () => {
  patchSettings({ locale: els.localeSelect.value });
});

els.clearMarksBtn.addEventListener("click", async () => {
  const res = await sendMessage({ type: "CLEAR_CLAIMED_MARKS" });
  if (res?.state) render(res.state);
});

for (const btn of els.tabButtons) {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    for (const b of els.tabButtons) {
      b.classList.toggle("active", b === btn);
    }
    els.tabGames.classList.toggle("hidden", target !== "games");
    els.tabSettings.classList.toggle("hidden", target !== "settings");
  });
}

// Сворачивание блока напоминалок (по умолчанию открыт)
const TIPS_STORAGE_KEY = "fg_tips_collapsed";
function applyTipsState(collapsed) {
  if (!els.tipsCard || !els.toggleTipsBtn) return;
  els.tipsCard.classList.toggle("is-collapsed", collapsed);
  els.toggleTipsBtn.textContent = collapsed ? "Показать" : "Скрыть";
}

if (els.toggleTipsBtn) {
  let collapsed = false;
  try {
    collapsed = localStorage.getItem(TIPS_STORAGE_KEY) === "1";
  } catch {
    collapsed = false;
  }
  applyTipsState(collapsed);

  els.toggleTipsBtn.addEventListener("click", () => {
    const next = !els.tipsCard.classList.contains("is-collapsed");
    applyTipsState(next);
    try {
      localStorage.setItem(TIPS_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  });
}

let reloadTimer = null;
chrome.storage.onChanged.addListener(() => {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    loadState();
  }, 80);
});

loadState();
