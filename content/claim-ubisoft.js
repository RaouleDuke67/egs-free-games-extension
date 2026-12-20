(function () {
  const T = globalThis.__FREE_TRACKER__ || globalThis.__EGS_TRACKER__;
  if (!T) return;

  const SUCCESS_RE =
    /(added to your library|in your library|добавлено в вашу библиотеку|в вашей библиотеке|all set)/i;
  const CLAIM_BTN_RE =
    /^(получить бесплатно|get it for free|get free|claim|добавить в библиотеку|add to library)$/i;

  let clickedClaim = false;
  let passiveMode = false;
  let finished = false;

  function hasNonZeroPriceNear(buttonEl) {
    let container = buttonEl;
    for (let i = 0; i < 5 && container?.parentElement; i += 1) {
      const parent = container.parentElement;
      if (T.normalizeText(parent.innerText).length > 600) break;
      container = parent;
    }
    if (!container) return false;

    const nodes = container.querySelectorAll("span, div, p");
    for (const el of nodes) {
      if (!T.isVisible(el) || T.isStruckThrough(el)) continue;
      if (el.children.length > 0) continue;
      const raw = (el.textContent || "").trim();
      if (!raw || raw.length > 32) continue;
      if (!/[₽$€£₴₸₺]|usd|eur|rub|try|gbp|pln/i.test(raw)) continue;
      const parsed = T.parsePriceValue(raw);
      if (parsed.known && !parsed.isZero) return true;
    }
    return false;
  }

  async function tick() {
    if (finished) return;

    const job = await T.getTabJob();
    if (!job || job.launcher !== "ubisoft") {
      finished = true;
      return;
    }

    if (job.status !== "running") {
      passiveMode = true;
    }

    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 3000);

    // 1. Проверка статуса владения / успеха
    if (SUCCESS_RE.test(bodyText)) {
      finished = true;
      if (clickedClaim || passiveMode) {
        T.updateBanner("Ubisoft: игра добавлена в библиотеку!", "success");
        await T.reportEvent({ type: "CLAIMED" });
      } else {
        T.updateBanner("Ubisoft: игра уже в библиотеке.", "success");
        await T.reportEvent({ type: "ALREADY_OWNED" });
      }
      return;
    }

    if (passiveMode) return;

    // 2. Капча / антибот
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      T.updateBanner("Ubisoft: обнаружена проверка/капча — пройди вручную.", "warn");
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    if (clickedClaim) return;

    // 3. Ищем кнопку бесплатного получения
    const buttons = Array.from(document.querySelectorAll("button, a[role='button']")).filter(
      T.isVisible
    );

    const claimBtn = buttons.find((btn) =>
      CLAIM_BTN_RE.test(T.normalizeText(btn.innerText || btn.textContent))
    );

    if (!claimBtn) return;

    if (hasNonZeroPriceNear(claimBtn)) {
      passiveMode = true;
      T.updateBanner("Ubisoft: обнаружена ненулевая цена — остановлено!", "warn");
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: "Рядом с кнопкой получения Ubisoft найдена ненулевая цена."
      });
      return;
    }

    clickedClaim = true;
    T.updateBanner("Ubisoft: нажимаю кнопку получения…", "info");
    await T.reportEvent({ type: "STEP_UPDATE", step: "Нажимаю кнопку получения в Ubisoft…" });
    claimBtn.click();
  }

  async function init() {
    const job = await T.getTabJob();
    if (!job || job.launcher !== "ubisoft") return;

    passiveMode = job.status !== "running";
    T.updateBanner(
      passiveMode
        ? "Ubisoft: ожидаю завершения вручную…"
        : `Ubisoft: открыта «${job.gameTitle}», проверяю страницу…`,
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
