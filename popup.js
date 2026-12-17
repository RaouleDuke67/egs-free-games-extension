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
  activeCounter: document.getElementById("activeCounter"),
  upcomingCounter: document.getElementById("upcomingCounter"),
  activeList: document.getElementById("activeList"),
  upcomingList: document.getElementById("upcomingList"),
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

function isSafeHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

function isSafeStoreUrl(raw) {
  if (!isSafeHttpsUrl(raw)) return false;
  try {
    return new URL(raw).hostname === "store.epicgames.com";
  } catch {
    return false;
  }
}

function formatLogTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function createGameCard(game, { isUpcoming, claimedInfo, claimState }) {
  const card = document.createElement("article");
  card.className = "game-card";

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

  const badge = document.createElement("span");
  badge.className = "game-badge";

  const isRunningThis =
    claimState.status !== "idle" && claimState.currentGameKey === game.key;

  if (isUpcoming) {
    badge.classList.add("upcoming");
    badge.textContent = game.isMystery ? "Тайная игра" : "Скоро";
  } else if (isRunningThis) {
    badge.classList.add("running");
    badge.textContent =
      claimState.status === "running" ? "Забираю…" : "Ждёт тебя";
  } else if (claimedInfo) {
    badge.classList.add("claimed");
    badge.textContent = "✓ Забрана";
  } else {
    badge.classList.add("new");
    badge.textContent = "Бесплатно";
  }
  coverWrap.appendChild(badge);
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
  } else {
    const left = formatTimeRemaining(game.endDate);
    meta.textContent = `До ${formatDateTime(game.endDate)}${left ? ` (${left})` : ""}`;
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
      claimBtn.textContent = claimState.status === "running" ? "В процессе…" : "Открыть вкладку";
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
  openBtn.className = isUpcoming || !game.claimable ? "btn btn-secondary btn-grow" : "btn btn-secondary";
  openBtn.textContent = "Открыть";
  openBtn.addEventListener("click", () => {
    if (isSafeStoreUrl(game.url)) {
      chrome.tabs.create({ url: game.url, active: true });
    }
  });
  actions.appendChild(openBtn);

  if (!isUpcoming && game.claimable) {
    const markBtn = document.createElement("button");
    markBtn.className = `btn btn-secondary btn-check ${claimedInfo ? "is-claimed" : ""}`;
    markBtn.title = claimedInfo ? "Снять отметку «Забрана»" : "Отметить вручную как забранную";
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
  const { settings, games, claimed, claimState, logs } = state;

  // Время проверки
  els.lastChecked.textContent = games.lastCheckedAt
    ? `Обновлено: ${formatDateTime(games.lastCheckedAt)}`
    : "Ещё не проверялось";

  // Ошибка API
  if (games.lastError) {
    els.errorBanner.textContent = `Ошибка EGS API: ${games.lastError}`;
    els.errorBanner.classList.remove("hidden");
  } else {
    els.errorBanner.classList.add("hidden");
  }

  // Тумблер и настройки
  els.autoClaimToggle.checked = Boolean(settings.autoClaimEnabled);
  els.notificationsToggle.checked = Boolean(settings.notificationsEnabled);
  els.backgroundTabToggle.checked = Boolean(settings.openTabInBackground);
  els.closeTabToggle.checked = Boolean(settings.closeTabAfterClaim);
  els.intervalSelect.value = String(settings.checkIntervalMinutes || 30);
  els.countrySelect.value = settings.country || "";
  els.localeSelect.value = settings.locale || "ru";

  // Баннер автоматизации
  if (claimState.status && claimState.status !== "idle") {
    els.statusBanner.classList.remove("hidden");
    const isPaused = claimState.status.startsWith("paused_");
    els.statusBanner.classList.toggle("warn", isPaused);

    if (claimState.status === "running") {
      els.statusTitle.textContent = `Забираю: ${claimState.currentGameTitle || "игру"}`;
      els.statusDesc.textContent = claimState.step || claimState.message || "Работаю во вкладке…";
    } else if (claimState.status === "paused_captcha") {
      els.statusTitle.textContent = "Нужно пройти капчу";
      els.statusDesc.textContent = claimState.message || "Открой вкладку и пройди проверку EGS.";
    } else if (claimState.status === "paused_login") {
      els.statusTitle.textContent = "Нужен вход в Epic Games";
      els.statusDesc.textContent = claimState.message || "Войди в аккаунт в открытой вкладке.";
    } else {
      els.statusTitle.textContent = "Нужна проверка вручную";
      els.statusDesc.textContent = claimState.message || claimState.step || "Проверь вкладку EGS.";
    }
  } else {
    els.statusBanner.classList.add("hidden");
  }

  // Активные и предстоящие игры
  const activeGames = Array.isArray(games.active) ? games.active : [];
  const upcomingGames = Array.isArray(games.upcoming) ? games.upcoming : [];

  const unclaimed = activeGames.filter((g) => g.claimable && !claimed[g.key]);
  els.unclaimedCount.textContent = String(unclaimed.length);
  els.claimAllRow.classList.toggle("hidden", unclaimed.length === 0 || claimState.status === "running");

  els.activeCounter.textContent = String(activeGames.length);
  els.upcomingCounter.textContent = String(upcomingGames.length);

  els.activeList.innerHTML = "";
  if (activeGames.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Сейчас активных бесплатных раздач не найдено.";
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
    // Если ещё ни разу не проверялось — проверим сразу при первом открытии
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

// Автообновление попапа при изменении хранилища из background (с дебаунсом)
let reloadTimer = null;
chrome.storage.onChanged.addListener(() => {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    loadState();
  }, 80);
});

loadState();
