(function () {
  const T = globalThis.__FREE_TRACKER__ || globalThis.__EGS_TRACKER__;
  if (!T) return;

  const SUCCESS_RE =
    /(добавлено в вашу библиотеку|added to your library|has been added to your account|уже в вашей библиотеке|already in your library|thank you for claiming|спасибо)/i;
  const GO_TO_GIVEAWAY_RE = /(перейти к раздаче|go to giveaway)/i;
  const CLAIM_BTN_RE =
    /(добавить в библиотеку|add to library|yes,\s*and claim the game|да,\s*забрать игру|забрать бесплатно|claim(\s+now|\s+game)?)/i;

  let clickedGiveawayLink = false;
  let clickedClaim = false;
  let passiveMode = false;
  let finished = false;

  function detectLoginPrompt() {
    const loginFrames = document.querySelectorAll(
      'iframe[src*="auth.gog.com"], iframe[src*="login.gog.com"]'
    );
    for (const f of loginFrames) {
      if (T.isVisible(f)) return true;
    }
    return false;
  }

  function blockHasNonZeroPrice(container) {
    const els = container.querySelectorAll("span, div, p");
    for (const el of els) {
      if (!T.isVisible(el) || T.isStruckThrough(el)) continue;
      if (el.children.length > 0) continue;
      const raw = (el.textContent || "").trim();
      if (!raw || raw.length > 28) continue;
      if (!/[₽$€£₴₸₺]|usd|eur|rub|try|pln|gbp/i.test(raw)) continue;
      const parsed = T.parsePriceValue(raw);
      if (parsed.known && !parsed.isZero) return true;
    }
    return false;
  }

  function isOwnedOnGamePage() {
    const goLib = document.querySelector(".go-to-library-button");
    if (goLib && T.isVisible(goLib)) return true;
    return false;
  }

  async function tick() {
    if (finished) return;

    const job = await T.getTabJob();
    if (!job || job.launcher !== "gog") {
      finished = true;
      return;
    }

    if (job.status !== "running") {
      passiveMode = true;
    }

    // 1. Проверка статуса владения / успеха
    const giveawaySection =
      document.querySelector("#giveaway, .giveaway, [class*='giveaway-banner']") || null;
    const giveawayText = giveawaySection ? T.normalizeText(giveawaySection.innerText) : "";

    if (isOwnedOnGamePage() || (giveawayText && SUCCESS_RE.test(giveawayText))) {
      finished = true;
      if (clickedClaim || passiveMode) {
        T.updateBanner("GOG: игра добавлена в библиотеку!", "success");
        await T.reportEvent({ type: "CLAIMED" });
      } else {
        T.updateBanner("GOG: игра уже есть в библиотеке.", "success");
        await T.reportEvent({ type: "ALREADY_OWNED" });
      }
      return;
    }

    if (passiveMode) return;

    // 2. Капча / антибот
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      T.updateBanner("GOG: обнаружена проверка/капча — пройди вручную.", "warn");
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    // 3. Модалка / фрейм входа
    if (detectLoginPrompt()) {
      passiveMode = true;
      T.updateBanner("GOG: требуется вход в аккаунт.", "warn");
      await T.reportEvent({ type: "LOGIN_REQUIRED" });
      return;
    }

    // 4. Со страницы игры переходим к блоку раздачи на главной
    if (!clickedGiveawayLink && !clickedClaim) {
      const goLink = document.querySelector("a.cart-button__state-giveaway");
      if (
        goLink &&
        T.isVisible(goLink) &&
        GO_TO_GIVEAWAY_RE.test(T.normalizeText(goLink.innerText || goLink.textContent))
      ) {
        clickedGiveawayLink = true;
        T.updateBanner("GOG: перехожу к раздаче…", "info");
        await T.reportEvent({ type: "STEP_UPDATE", step: "Перехожу к блоку раздачи GOG…" });
        goLink.click();
        return;
      }
    }

    if (clickedClaim) return;

    // 5. Ищем кнопку забора строго внутри блока раздачи
    const targetContainer =
      giveawaySection ||
      document.querySelector('[class*="giveaway"]') ||
      null;

    if (!targetContainer || !T.isVisible(targetContainer)) {
      return;
    }

    if (blockHasNonZeroPrice(targetContainer)) {
      passiveMode = true;
      T.updateBanner("GOG: обнаружена ненулевая цена — остановлено!", "warn");
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: "В блоке раздачи GOG найдена ненулевая цена."
      });
      return;
    }

    const buttons = Array.from(
      targetContainer.querySelectorAll("button, a[role='button'], a.button")
    ).filter(T.isVisible);

    const claimBtn = buttons.find((btn) =>
      CLAIM_BTN_RE.test(T.normalizeText(btn.innerText || btn.textContent))
    );

    if (!claimBtn) return;

    clickedClaim = true;
    T.updateBanner("GOG: забираю игру в библиотеку…", "info");
    await T.reportEvent({ type: "STEP_UPDATE", step: "Нажимаю кнопку забора в GOG…" });
    claimBtn.click();
  }

  async function init() {
    const job = await T.getTabJob();
    if (!job || job.launcher !== "gog") return;

    passiveMode = job.status !== "running";
    T.updateBanner(
      passiveMode
        ? "GOG: ожидаю завершения вручную…"
        : `GOG: открыта «${job.gameTitle}», ищу кнопку раздачи…`,
      passiveMode ? "warn" : "info"
    );

    await tick();
    const timer = setInterval(async () => {
      if (finished) {
        clearInterval(timer);
        return;
      }
      await tick();
    }, 1200);
  }

  init();
})();
