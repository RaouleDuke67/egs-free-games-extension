(function () {
  const T = globalThis.__FREE_TRACKER__ || globalThis.__EGS_TRACKER__;
  if (!T) return;

  const CLAIM_BTN_RE = /^(claim(\s+game|\s+tool|\s+access|\s+now)?|add to collection)$/i;
  const BUY_CLAIM_BTN_RE = /(download or claim|claim|get it free)/i;
  const NO_THANKS_RE = /no thanks,\s*just take me to the downloads/i;
  const LOGIN_CLAIM_RE = /log in to claim/i;

  let clickedBuyOrClaim = false;
  let clickedFinalClaim = false;
  let passiveMode = false;
  let finished = false;

  function isOwnedOrDownloaded() {
    const path = String(window.location.pathname || "");
    if (/\/download\//i.test(path) && clickedFinalClaim) return true;

    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 2000);
    if (bodyText.includes("you own this")) return true;

    return false;
  }

  function hasNonZeroProductPrice() {
    const priceEls = Array.from(
      document.querySelectorAll('[itemprop="price"], .price_value, .dollars')
    ).filter((el) => {
      if (!T.isVisible(el) || T.isStruckThrough(el)) return false;
      if (el.classList.contains("original_price")) return false;
      return true;
    });

    for (const el of priceEls) {
      const parsed = T.parsePriceValue(el.innerText || el.textContent);
      if (parsed.known && !parsed.isZero) return true;
    }
    return false;
  }

  async function tick() {
    if (finished) return;

    const job = await T.getTabJob();
    if (!job || job.launcher !== "itchio") {
      finished = true;
      return;
    }

    if (job.status !== "running") {
      passiveMode = true;
    }

    // 1. Проверка владения / успешного claim
    if (isOwnedOrDownloaded()) {
      finished = true;
      if (clickedFinalClaim || passiveMode) {
        T.updateBanner("itch.io: добавлено в аккаунт!", "success");
        await T.reportEvent({ type: "CLAIMED" });
      } else {
        T.updateBanner("itch.io: уже есть на аккаунте.", "success");
        await T.reportEvent({ type: "ALREADY_OWNED" });
      }
      return;
    }

    if (passiveMode) return;

    // 2. Капча / антибот
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      T.updateBanner("itch.io: обнаружена проверка/капча — пройди вручную.", "warn");
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 2500);
    if (LOGIN_CLAIM_RE.test(bodyText)) {
      passiveMode = true;
      T.updateBanner("itch.io: войди в аккаунт, чтобы забрать раздачу.", "warn");
      await T.reportEvent({ type: "LOGIN_REQUIRED" });
      return;
    }

    const isPurchasePage = /\/purchase(\b|\/|\?)/i.test(window.location.pathname || "");

    // 3. Страница /purchase — только claim за 0, никогда оплату!
    if (isPurchasePage) {
      if (clickedFinalClaim) return;

      const claimButtons = Array.from(
        document.querySelectorAll("button, a.button, input[type='submit']")
      ).filter(T.isVisible);

      const claimBtn = claimButtons.find((el) => {
        const txt = T.normalizeText(el.innerText || el.value || el.textContent);
        return CLAIM_BTN_RE.test(txt);
      });

      if (claimBtn) {
        // Убеждаемся, что не отображается ненулевая обязательная сумма к оплате
        const dueEl = document.querySelector(".total_due, .price_due, [class*='total_price']");
        if (dueEl && T.isVisible(dueEl)) {
          const parsed = T.parsePriceValue(dueEl.innerText || dueEl.textContent);
          if (parsed.known && !parsed.isZero) {
            passiveMode = true;
            T.updateBanner("itch.io: обнаружена ненулевая сумма — остановлено!", "warn");
            await T.reportEvent({
              type: "NON_ZERO_PRICE",
              reason: "На экране оформления itch.io сумма больше 0."
            });
            return;
          }
        }

        clickedFinalClaim = true;
        T.updateBanner("itch.io: нажимаю Claim…", "info");
        await T.reportEvent({ type: "STEP_UPDATE", step: "Нажимаю Claim на itch.io…" });
        claimBtn.click();
        return;
      }

      // Если доступна только прямая загрузка без привязки к аккаунту ("No thanks, just take me to the downloads")
      const directDownloadLink = Array.from(
        document.querySelectorAll("a.direct_download_btn, a")
      ).find((el) => T.isVisible(el) && NO_THANKS_RE.test(T.normalizeText(el.innerText)));

      if (directDownloadLink) {
        passiveMode = true;
        T.updateBanner("itch.io: бесплатная загрузка без автопривязки — нажми вручную.", "warn");
        await T.reportEvent({
          type: "MANUAL_REQUIRED",
          reason:
            "На itch.io открыта бесплатная загрузка без автопривязки — нажми «No thanks» или войди в аккаунт во вкладке."
        });
      }
      return;
    }

    // 4. Основная страница продукта itch.io
    if (clickedBuyOrClaim) return;

    if (hasNonZeroProductPrice()) {
      passiveMode = true;
      T.updateBanner("itch.io: цена больше 0 — автоклик отменён.", "warn");
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: "На странице itch.io указана ненулевая цена."
      });
      return;
    }

    const buyBtns = Array.from(document.querySelectorAll("a.buy_btn, button.buy_btn")).filter(
      T.isVisible
    );
    const btn = buyBtns.find((el) =>
      BUY_CLAIM_BTN_RE.test(T.normalizeText(el.innerText || el.textContent))
    );

    if (!btn) return;

    clickedBuyOrClaim = true;
    T.updateBanner("itch.io: открываю бесплатное оформление…", "info");
    await T.reportEvent({ type: "STEP_UPDATE", step: "Нажимаю «Download or claim» на itch.io…" });
    btn.click();
  }

  async function init() {
    const job = await T.getTabJob();
    if (!job || job.launcher !== "itchio") return;

    passiveMode = job.status !== "running";
    T.updateBanner(
      passiveMode
        ? "itch.io: ожидаю завершения вручную…"
        : `itch.io: открыта «${job.gameTitle}», проверяю цену 0…`,
      passiveMode ? "warn" : "info"
    );

    await tick();
    const timer = setInterval(async () => {
      if (finished) {
        clearInterval(timer);
        return;
      }
      await tick();
    }, 1100);
  }

  init();
})();
