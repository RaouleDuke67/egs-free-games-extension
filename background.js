import {
  LAUNCHERS,
  isLoginUrl,
  isSafeAllowedOpenUrl,
  isSupportedAutoClaimHost,
  mergeSettings,
  sanitizeSettingsPatch
} from "./lib/launchers.js";
import { fetchAllFreeItems } from "./lib/providers.js";

const ALARM_PERIODIC = "egs_periodic_check";
const ALARM_NEXT_DROP = "egs_next_drop_check";
const ALARM_WATCHDOG = "egs_claim_watchdog";

const WATCHDOG_TIMEOUT_MINUTES = 2;
const MAX_LOGS = 50;

const IDLE_CLAIM_STATE = {
  status: "idle", // idle | running | paused_captcha | paused_login | paused_manual
  currentGameKey: null,
  currentGameTitle: "",
  currentGameUrl: "",
  currentLauncher: "",
  currentTabId: null,
  queue: [],
  message: "",
  step: "",
  updatedAt: 0
};

let checkInFlight = null;

function isExtensionPageSender(sender) {
  return sender?.id === chrome.runtime.id && !sender?.tab;
}

function getLauncherLabel(launcherId) {
  return LAUNCHERS[launcherId]?.shortLabel || launcherId || "Лаунчер";
}

async function readStore() {
  const data = await chrome.storage.local.get([
    "settings",
    "games",
    "claimed",
    "notified",
    "claimState",
    "logs",
    "notificationActions"
  ]);

  const rawGames = data.games || {};
  return {
    settings: mergeSettings(data.settings),
    games: {
      active: Array.isArray(rawGames.active) ? rawGames.active : [],
      upcoming: Array.isArray(rawGames.upcoming) ? rawGames.upcoming : [],
      providerErrors: Array.isArray(rawGames.providerErrors)
        ? rawGames.providerErrors
        : [],
      lastCheckedAt: rawGames.lastCheckedAt || 0,
      lastError: rawGames.lastError || ""
    },
    claimed: data.claimed || {},
    notified: data.notified || {},
    claimState: { ...IDLE_CLAIM_STATE, ...(data.claimState || {}) },
    logs: Array.isArray(data.logs) ? data.logs : [],
    notificationActions: data.notificationActions || {}
  };
}

async function addLog(text, level = "info") {
  const { logs } = await chrome.storage.local.get(["logs"]);
  const next = Array.isArray(logs) ? logs : [];
  next.unshift({
    ts: Date.now(),
    level,
    text: String(text)
  });
  await chrome.storage.local.set({ logs: next.slice(0, MAX_LOGS) });
}

async function updateBadge() {
  const { games, claimed, claimState } = await readStore();
  const activeGames = Array.isArray(games.active) ? games.active : [];
  const unclaimedCount = activeGames.filter((g) => !claimed[g.key]).length;

  if (
    claimState.status === "paused_captcha" ||
    claimState.status === "paused_login" ||
    claimState.status === "paused_manual"
  ) {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" });
    return;
  }

  if (claimState.status === "running") {
    await chrome.action.setBadgeText({ text: "..." });
    await chrome.action.setBadgeBackgroundColor({ color: "#3b82f6" });
    return;
  }

  if (unclaimedCount > 0) {
    await chrome.action.setBadgeText({ text: String(unclaimedCount) });
    await chrome.action.setBadgeBackgroundColor({ color: "#10b981" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
  }
}

async function notifyUser({ id, title, message, action }) {
  const { settings, notificationActions } = await readStore();
  if (!settings.notificationsEnabled) return;

  const notifId = id || `fg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const nextActions = { ...notificationActions };
  if (action) {
    nextActions[notifId] = { ...action, createdAt: Date.now() };
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const [k, v] of Object.entries(nextActions)) {
      if ((v?.createdAt || 0) < cutoff) delete nextActions[k];
    }
    await chrome.storage.local.set({ notificationActions: nextActions });
  }

  try {
    await chrome.notifications.create(notifId, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title,
      message,
      priority: 2
    });
  } catch (err) {
    console.warn("Notification error:", err);
  }
}

async function scheduleAlarms(settings, upcomingGames = []) {
  const period = Math.max(5, Number(settings.checkIntervalMinutes) || 30);
  await chrome.alarms.create(ALARM_PERIODIC, { periodInMinutes: period });

  await chrome.alarms.clear(ALARM_NEXT_DROP);
  const now = Date.now();
  const nextStarts = upcomingGames
    .map((g) => Date.parse(g.startDate || ""))
    .filter((ms) => !Number.isNaN(ms) && ms > now)
    .sort((a, b) => a - b);

  if (nextStarts.length > 0) {
    const targetWhen = nextStarts[0] + 2 * 60 * 1000;
    await chrome.alarms.create(ALARM_NEXT_DROP, { when: targetWhen });
  }
}

async function focusTab(tabId) {
  if (!tabId) return false;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    await chrome.tabs.update(tabId, { active: true });
    return true;
  } catch {
    return false;
  }
}

async function safeCloseTab(tabId) {
  if (!tabId) return;
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // Вкладка уже могла быть закрыта пользователем
  }
}

async function setClaimState(patch) {
  const { claimState } = await readStore();
  const next = {
    ...claimState,
    ...patch,
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({ claimState: next });
  await updateBadge();
  return next;
}

async function resetClaimState(message = "") {
  await chrome.alarms.clear(ALARM_WATCHDOG);
  const next = {
    ...IDLE_CLAIM_STATE,
    message,
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({ claimState: next });
  await updateBadge();
  return next;
}

async function startNextInQueue() {
  const { settings, games, claimed, claimState } = await readStore();
  const activeByKey = new Map((games.active || []).map((g) => [g.key, g]));

  const remaining = (claimState.queue || []).filter((key) => {
    const g = activeByKey.get(key);
    return g && g.claimable && !claimed[key];
  });

  if (remaining.length === 0) {
    await resetClaimState("Очередь завершена");
    return;
  }

  const [nextKey, ...restQueue] = remaining;
  const game = activeByKey.get(nextKey);
  const launcherLabel = getLauncherLabel(game.launcher);

  await addLog(`Запускаю забор (${launcherLabel}): ${game.title}`);

  let tab;
  try {
    if (!isSafeAllowedOpenUrl(game.url)) {
      throw new Error("URL не входит в список разрешённых доменов");
    }
    tab = await chrome.tabs.create({
      url: game.url,
      active: !settings.openTabInBackground
    });
  } catch (err) {
    await addLog(
      `Не удалось открыть вкладку (${launcherLabel}) для ${game.title}: ${err.message}`,
      "error"
    );
    await setClaimState({ queue: restQueue });
    await startNextInQueue();
    return;
  }

  await setClaimState({
    status: "running",
    currentGameKey: game.key,
    currentGameTitle: game.title,
    currentGameUrl: game.url,
    currentLauncher: game.launcher || "egs",
    currentTabId: tab.id,
    queue: restQueue,
    step: `Открываю страницу (${launcherLabel})…`,
    message: `Забираю «${game.title}» (${launcherLabel})…`
  });

  await chrome.alarms.create(ALARM_WATCHDOG, { delayInMinutes: WATCHDOG_TIMEOUT_MINUTES });
}

async function enqueueGames(gameKeys, { trigger = "manual" } = {}) {
  const { games, claimed, claimState } = await readStore();
  const activeByKey = new Map((games.active || []).map((g) => [g.key, g]));

  const validKeys = [];
  for (const key of gameKeys) {
    const game = activeByKey.get(key);
    if (!game || !game.claimable || claimed[key]) continue;
    if (key === claimState.currentGameKey && claimState.status !== "idle") continue;
    if (!validKeys.includes(key)) validKeys.push(key);
  }

  if (validKeys.length === 0) {
    return { started: false, reason: "Нет подходящих раздач для автозабора" };
  }

  const mergedQueue = Array.from(new Set([...(claimState.queue || []), ...validKeys]));

  if (claimState.status === "running") {
    await setClaimState({ queue: mergedQueue });
    await addLog(`Добавлено в очередь (${trigger}): ${validKeys.length} шт.`);
    return { started: true, queued: mergedQueue.length };
  }

  if (
    claimState.status === "paused_captcha" ||
    claimState.status === "paused_login" ||
    claimState.status === "paused_manual"
  ) {
    let tabAlive = false;
    if (claimState.currentTabId) {
      try {
        await chrome.tabs.get(claimState.currentTabId);
        tabAlive = true;
      } catch {
        tabAlive = false;
      }
    }
    if (tabAlive) {
      await setClaimState({ queue: mergedQueue });
      await focusTab(claimState.currentTabId);
      return { started: false, reason: "Автоматизация ждёт твоего действия в открытой вкладке" };
    }
  }

  await setClaimState({
    ...IDLE_CLAIM_STATE,
    queue: mergedQueue
  });
  await startNextInQueue();
  return { started: true, queued: mergedQueue.length };
}

async function checkFreeGames({ trigger = "alarm" } = {}) {
  if (checkInFlight) return checkInFlight;

  checkInFlight = (async () => {
    const { settings, claimed, notified } = await readStore();
    try {
      const result = await fetchAllFreeItems(settings);

      const gamesData = {
        active: result.active,
        upcoming: result.upcoming,
        providerErrors: result.providerErrors || [],
        lastCheckedAt: result.fetchedAt,
        lastError: ""
      };

      const nextNotified = { ...notified };
      const newlyDiscovered = [];

      for (const game of result.active) {
        if (!claimed[game.key] && !nextNotified[game.key]) {
          newlyDiscovered.push(game);
          nextNotified[game.key] = Date.now();
        }
      }

      await chrome.storage.local.set({
        games: gamesData,
        notified: nextNotified
      });

      await scheduleAlarms(settings, result.upcoming);
      await updateBadge();

      const errSuffix =
        result.providerErrors?.length > 0
          ? ` (ошибок источников: ${result.providerErrors.length})`
          : "";
      await addLog(
        `Проверка (${trigger}): найдено ${result.active.length}, скоро ${result.upcoming.length}${errSuffix}`
      );

      if (newlyDiscovered.length > 0) {
        const preview = newlyDiscovered
          .slice(0, 3)
          .map((g) => `${g.title} (${getLauncherLabel(g.launcher)})`)
          .join(", ");
        const extra =
          newlyDiscovered.length > 3 ? ` и ещё ${newlyDiscovered.length - 3}` : "";

        const willAutoClaimAny =
          settings.autoClaimEnabled && newlyDiscovered.some((g) => g.autoClaimAllowed);

        await notifyUser({
          title:
            newlyDiscovered.length === 1
              ? `Новая раздача: ${getLauncherLabel(newlyDiscovered[0].launcher)}`
              : `Новые бесплатные раздачи (${newlyDiscovered.length})!`,
          message: willAutoClaimAny
            ? `${preview}${extra} — запускаю автозабор.`
            : `${preview}${extra} — нажми, чтобы открыть.`,
          action: {
            type: "open_url",
            url: newlyDiscovered[0].url
          }
        });
      }

      if (settings.autoClaimEnabled) {
        const autoKeys = result.active
          .filter((g) => g.autoClaimAllowed && !claimed[g.key])
          .map((g) => g.key);

        if (autoKeys.length > 0) {
          await enqueueGames(autoKeys, { trigger: "auto" });
        }
      }

      return { ok: true, games: gamesData };
    } catch (err) {
      const errorMsg = err?.message || "Ошибка сети при запросе раздач";
      const { games } = await readStore();
      await chrome.storage.local.set({
        games: {
          ...games,
          lastError: errorMsg,
          lastCheckedAt: Date.now()
        }
      });
      await addLog(`Ошибка проверки: ${errorMsg}`, "error");
      return { ok: false, error: errorMsg };
    } finally {
      checkInFlight = null;
    }
  })();

  return checkInFlight;
}

async function handleClaimResult(senderTabId, payload) {
  const { settings, claimed, claimState } = await readStore();
  if (!claimState.currentTabId || senderTabId !== claimState.currentTabId) {
    return { ignored: true };
  }

  const gameKey = claimState.currentGameKey;
  const gameTitle = claimState.currentGameTitle || "Раздача";
  const launcherLabel = getLauncherLabel(claimState.currentLauncher);

  switch (payload.type) {
    case "STEP_UPDATE": {
      await setClaimState({ step: payload.step || "" });
      await chrome.alarms.create(ALARM_WATCHDOG, { delayInMinutes: WATCHDOG_TIMEOUT_MINUTES });
      return { ok: true };
    }

    case "CLAIMED":
    case "ALREADY_OWNED": {
      await chrome.alarms.clear(ALARM_WATCHDOG);
      const method = payload.type === "ALREADY_OWNED" ? "already_owned" : "auto_claim";
      const nextClaimed = {
        ...claimed,
        [gameKey]: {
          claimedAt: Date.now(),
          title: gameTitle,
          launcher: claimState.currentLauncher || "egs",
          method
        }
      };
      await chrome.storage.local.set({ claimed: nextClaimed });

      const logText =
        payload.type === "ALREADY_OWNED"
          ? `«${gameTitle}» (${launcherLabel}) уже в библиотеке — отмечено.`
          : `«${gameTitle}» (${launcherLabel}) успешно забрана!`;
      await addLog(logText, "success");

      await notifyUser({
        title:
          payload.type === "ALREADY_OWNED"
            ? `Уже в библиотеке (${launcherLabel})`
            : `Забрано в ${launcherLabel}!`,
        message: gameTitle,
        action: { type: "open_url", url: claimState.currentGameUrl }
      });

      if (settings.closeTabAfterClaim) {
        setTimeout(() => {
          safeCloseTab(senderTabId);
        }, 2500);
      }

      const remainingQueue = claimState.queue || [];
      if (remainingQueue.length > 0) {
        await setClaimState({
          currentGameKey: null,
          currentTabId: null,
          currentLauncher: "",
          status: "idle"
        });
        await startNextInQueue();
      } else {
        await resetClaimState(logText);
      }
      return { ok: true };
    }

    case "CAPTCHA_DETECTED": {
      await chrome.alarms.clear(ALARM_WATCHDOG);
      const msg = `${launcherLabel} показал проверку/капчу для «${gameTitle}». Пройди её вручную во вкладке.`;
      await addLog(msg, "warn");
      await setClaimState({
        status: "paused_captcha",
        step: "Нужно пройти капчу вручную",
        message: msg
      });
      await focusTab(senderTabId);
      await notifyUser({
        title: `${launcherLabel}: пройди капчу вручную`,
        message: `Открой вкладку с «${gameTitle}» и заверши оформление.`,
        action: { type: "focus_tab", tabId: senderTabId }
      });
      return { ok: true };
    }

    case "LOGIN_REQUIRED": {
      await chrome.alarms.clear(ALARM_WATCHDOG);
      const msg = `Нужен вход в ${launcherLabel} для «${gameTitle}». Войди во вкладке.`;
      await addLog(msg, "warn");
      await setClaimState({
        status: "paused_login",
        step: `Требуется вход в ${launcherLabel}`,
        message: msg
      });
      await focusTab(senderTabId);
      await notifyUser({
        title: `${launcherLabel}: нужен вход в аккаунт`,
        message: `Войди в ${launcherLabel} в открытой вкладке, чтобы забрать «${gameTitle}».`,
        action: { type: "focus_tab", tabId: senderTabId }
      });
      return { ok: true };
    }

    case "NON_ZERO_PRICE":
    case "REGION_UNAVAILABLE":
    case "MANUAL_REQUIRED": {
      await chrome.alarms.clear(ALARM_WATCHDOG);
      const reason =
        payload.reason ||
        (payload.type === "NON_ZERO_PRICE"
          ? "Цена не равна 0 — автоматизация остановлена для безопасности."
          : payload.type === "REGION_UNAVAILABLE"
            ? claimState.currentLauncher === "egs"
              ? "Игра недоступна в регионе: для EGS включи VPN и используй аккаунт с регионом не РФ."
              : "Продукт недоступен в регионе аккаунта."
            : "Требуется ручное подтверждение на странице.");

      const msg = `«${gameTitle}» (${launcherLabel}): ${reason}`;
      await addLog(msg, "warn");
      await setClaimState({
        status: "paused_manual",
        step: reason,
        message: msg
      });
      await focusTab(senderTabId);
      await notifyUser({
        title: `${launcherLabel}: проверь страницу вручную`,
        message: msg,
        action: { type: "focus_tab", tabId: senderTabId }
      });
      return { ok: true };
    }

    default:
      return { ignored: true };
  }
}

// События жизненного цикла расширения
chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await readStore();
  await chrome.storage.local.set({ settings });
  await addLog("Расширение обновлено/установлено (v2.0.0)");
  await scheduleAlarms(settings);
  await checkFreeGames({ trigger: "install" });
});

chrome.runtime.onStartup.addListener(async () => {
  const { settings, claimState } = await readStore();
  if (claimState.status !== "idle") {
    await resetClaimState("");
  }
  await scheduleAlarms(settings);
  await checkFreeGames({ trigger: "startup" });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_PERIODIC || alarm.name === ALARM_NEXT_DROP) {
    await checkFreeGames({ trigger: alarm.name });
  } else if (alarm.name === ALARM_WATCHDOG) {
    const { claimState } = await readStore();
    if (claimState.status === "running") {
      const label = getLauncherLabel(claimState.currentLauncher);
      const msg = `Таймаут ожидания (${label}) для «${claimState.currentGameTitle}». Проверь вкладку вручную.`;
      await addLog(msg, "warn");
      await setClaimState({
        status: "paused_manual",
        step: "Истекло время ожидания страницы",
        message: msg
      });
      await focusTab(claimState.currentTabId);
      await notifyUser({
        title: `${label}: требуется внимание`,
        message: msg,
        action: { type: "focus_tab", tabId: claimState.currentTabId }
      });
    }
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const { claimState } = await readStore();
  if (!claimState.currentTabId || tabId !== claimState.currentTabId) return;

  const url = changeInfo.url || tab?.url || "";
  if (!url) return;

  if (claimState.status === "running") {
    if (isLoginUrl(url)) {
      await handleClaimResult(tabId, { type: "LOGIN_REQUIRED" });
      return;
    }

    if (
      /^https:\/\//i.test(url) &&
      !isSupportedAutoClaimHost(url, claimState.currentLauncher)
    ) {
      await handleClaimResult(tabId, {
        type: "MANUAL_REQUIRED",
        reason: "Открыт сторонний сайт раздачи — забери вручную во вкладке."
      });
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { claimState } = await readStore();
  if (claimState.currentTabId && tabId === claimState.currentTabId) {
    await chrome.alarms.clear(ALARM_WATCHDOG);
    await addLog(`Вкладка забора «${claimState.currentGameTitle}» закрыта пользователем.`);
    const remainingQueue = claimState.queue || [];
    if (claimState.status === "running" && remainingQueue.length > 0) {
      await setClaimState({
        currentTabId: null,
        currentGameKey: null,
        currentLauncher: "",
        status: "idle"
      });
      await startNextInQueue();
    } else {
      await resetClaimState("Забор остановлен (вкладка закрыта)");
    }
  }
});

chrome.notifications.onClicked.addListener(async (notifId) => {
  const { notificationActions } = await readStore();
  const action = notificationActions[notifId];
  if (!action) return;

  if (action.type === "focus_tab" && action.tabId) {
    const focused = await focusTab(action.tabId);
    if (!focused && isSafeAllowedOpenUrl(action.url)) {
      await chrome.tabs.create({ url: action.url, active: true });
    }
  } else if (action.type === "open_url" && isSafeAllowedOpenUrl(action.url)) {
    await chrome.tabs.create({ url: action.url, active: true });
  }

  chrome.notifications.clear(notifId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (sender?.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: "Forbidden sender" });
      return;
    }

    const fromExtensionPage = isExtensionPageSender(sender);

    switch (message?.type) {
      case "GET_STATE": {
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const state = await readStore();
        sendResponse({ ok: true, state });
        return;
      }

      case "REFRESH_NOW": {
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const result = await checkFreeGames({ trigger: "manual" });
        const state = await readStore();
        sendResponse({ ...result, state });
        return;
      }

      case "UPDATE_SETTINGS": {
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const { settings, games } = await readStore();
        const patch = sanitizeSettingsPatch(message.patch, settings);
        const nextSettings = mergeSettings({ ...settings, ...patch });
        await chrome.storage.local.set({ settings: nextSettings });
        await scheduleAlarms(nextSettings, games.upcoming || []);
        await addLog(
          `Настройки обновлены (автозабор: ${nextSettings.autoClaimEnabled ? "ВКЛ" : "ВЫКЛ"})`
        );

        const needRefetch =
          patch.country !== undefined ||
          patch.locale !== undefined ||
          patch.contentTypes !== undefined ||
          (patch.launchers !== undefined &&
            Object.keys(patch.launchers).some(
              (id) => patch.launchers[id]?.track !== settings.launchers[id]?.track
            ));

        if (needRefetch) {
          await checkFreeGames({ trigger: "settings_change" });
        } else {
          // Пересчитываем флаг autoClaimAllowed в текущем списке без лишнего запроса
          const refreshedActive = (games.active || []).map((g) => ({
            ...g,
            autoClaimAllowed: Boolean(
              g.claimable &&
                nextSettings.launchers[g.launcher]?.autoClaim &&
                LAUNCHERS[g.launcher]?.supportsAutoClaim
            )
          }));
          await chrome.storage.local.set({
            games: { ...games, active: refreshedActive }
          });

          const turnedOnAuto =
            patch.autoClaimEnabled === true ||
            (nextSettings.autoClaimEnabled && patch.launchers !== undefined);

          if (turnedOnAuto) {
            const { claimed } = await readStore();
            const keysToClaim = refreshedActive
              .filter((g) => g.autoClaimAllowed && !claimed[g.key])
              .map((g) => g.key);
            if (keysToClaim.length > 0) {
              await enqueueGames(keysToClaim, { trigger: "toggle_on" });
            }
          }
        }

        const state = await readStore();
        sendResponse({ ok: true, state });
        return;
      }

      case "START_CLAIM_ONE": {
        if (!fromExtensionPage || typeof message.gameKey !== "string") {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const res = await enqueueGames([message.gameKey], { trigger: "manual_one" });
        const state = await readStore();
        sendResponse({ ok: true, ...res, state });
        return;
      }

      case "START_CLAIM_ALL": {
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const { games, claimed } = await readStore();
        const keys = (games.active || [])
          .filter((g) => g.autoClaimAllowed && !claimed[g.key])
          .map((g) => g.key);
        const res = await enqueueGames(keys, { trigger: "manual_all" });
        const state = await readStore();
        sendResponse({ ok: true, ...res, state });
        return;
      }

      case "STOP_CLAIM": {
        const { claimState } = await readStore();
        const isActiveJobTab =
          Boolean(sender?.tab?.id) && sender.tab.id === claimState.currentTabId;
        if (!fromExtensionPage && !isActiveJobTab) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        if (fromExtensionPage && message.closeTab && claimState.currentTabId) {
          await safeCloseTab(claimState.currentTabId);
        }
        await addLog("Автоматизация остановлена пользователем");
        await resetClaimState("Остановлено пользователем");
        const state = fromExtensionPage ? await readStore() : undefined;
        sendResponse({ ok: true, ...(state ? { state } : {}) });
        return;
      }

      case "FOCUS_ACTIVE_TAB": {
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const { claimState } = await readStore();
        const focused = await focusTab(claimState.currentTabId);
        if (!focused && isSafeAllowedOpenUrl(claimState.currentGameUrl)) {
          await chrome.tabs.create({ url: claimState.currentGameUrl, active: true });
        }
        sendResponse({ ok: true, focused });
        return;
      }

      case "TOGGLE_CLAIMED_MARK": {
        if (!fromExtensionPage || typeof message.gameKey !== "string") {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        const { claimed, games } = await readStore();
        const nextClaimed = { ...claimed };
        if (nextClaimed[message.gameKey]) {
          delete nextClaimed[message.gameKey];
        } else {
          const game = (games.active || []).find((g) => g.key === message.gameKey);
          nextClaimed[message.gameKey] = {
            claimedAt: Date.now(),
            title: game?.title || message.gameKey,
            launcher: game?.launcher || "",
            method: "manual_mark"
          };
        }
        await chrome.storage.local.set({ claimed: nextClaimed });
        await updateBadge();
        const state = await readStore();
        sendResponse({ ok: true, state });
        return;
      }

      case "CLEAR_CLAIMED_MARKS": {
        if (!fromExtensionPage) {
          sendResponse({ ok: false, error: "Forbidden" });
          return;
        }
        await chrome.storage.local.set({ claimed: {}, notified: {} });
        await updateBadge();
        await addLog("Отметки забранных раздач сброшены");
        const state = await readStore();
        sendResponse({ ok: true, state });
        return;
      }

      // Сообщения от content scripts
      case "GET_TAB_JOB": {
        const tabId = sender?.tab?.id;
        const { claimState } = await readStore();
        if (!tabId || claimState.currentTabId !== tabId || claimState.status === "idle") {
          sendResponse({ active: false });
          return;
        }
        sendResponse({
          active: true,
          status: claimState.status,
          gameKey: claimState.currentGameKey,
          gameTitle: claimState.currentGameTitle,
          gameUrl: claimState.currentGameUrl,
          launcher: claimState.currentLauncher || "egs"
        });
        return;
      }

      case "CLAIM_EVENT": {
        const tabId = sender?.tab?.id;
        if (!tabId) {
          sendResponse({ ignored: true });
          return;
        }
        const res = await handleClaimResult(tabId, message.payload || {});
        sendResponse(res);
        return;
      }

      default:
        sendResponse({ ok: false, error: "Unknown message type" });
    }
  })().catch((err) => {
    console.error("Message handler error:", err);
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
