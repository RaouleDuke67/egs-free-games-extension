(function () {
  const T = globalThis.__EGS_TRACKER__;
  if (!T) return;

  const OWNED_RE = /^(в библиотеке|в вашей библиотеке|in library|owned|уже в библиотеке)$/i;
  const GET_RE = /^(получить|get)$/i;
  const PAID_CTA_RE = /(купить сейчас|buy now|предзаказ|pre-purchase|pre-order|подписаться|subscribe)/i;
  const UNAVAILABLE_RE =
    /(недоступен в вашем регионе|недоступна в вашем регионе|currently unavailable in your region|unavailable in your region|этот контент недоступен|this product is currently unavailable)/i;
  const AGE_GATE_CONTEXT_RE =
    /(возраст|18\+|mature content|appropriate for all ages|содержит материалы для взрослых|дата рождения|enter your date of birth)/i;
  const CONTINUE_BTN_RE = /^(продолжить|continue)$/i;

  let clickedGet = false;
  let clickedAgeGate = false;
  let passiveMode = false;
  let finished = false;
  let ticks = 0;

  function findPrimaryPurchaseButtons() {
    const byTestId = Array.from(
      document.querySelectorAll(
        '[data-testid="purchase-cta-button"], [data-testid="add-to-cart-cta-button"]'
      )
    ).filter(T.isVisible);

    if (byTestId.length > 0) return byTestId;

    // Fallback: видимые кнопки на странице
    return Array.from(document.querySelectorAll("button, a[role='button']")).filter((el) => {
      if (!T.isVisible(el)) return false;
      const txt = T.normalizeText(el.innerText || el.textContent);
      return OWNED_RE.test(txt) || GET_RE.test(txt) || PAID_CTA_RE.test(txt);
    });
  }

  function hasNonZeroActivePriceNear(buttonEl) {
    // Находим ближайший компактный блок карточки покупки вокруг кнопки
    let container = buttonEl;
    for (let i = 0; i < 5 && container?.parentElement; i += 1) {
      const parent = container.parentElement;
      const parentText = T.normalizeText(parent.innerText);
      if (parentText.length > 700) break;
      container = parent;
    }

    if (!container) return false;

    // Сначала проверяем видимые незачёркнутые цены в этом блоке — любая цена > 0 блокирует клик
    const priceCandidates = container.querySelectorAll("span, div, p");
    for (const el of priceCandidates) {
      if (!T.isVisible(el) || T.isStruckThrough(el)) continue;
      if (el.children.length > 0) continue;
      const raw = (el.textContent || "").trim();
      if (!raw || raw.length > 32) continue;
      if (!/[₽$€£₴₸₺]|usd|eur|rub|try|uah|kzt|gbp|pln/i.test(raw)) continue;
      const parsed = T.parsePriceValue(raw);
      if (parsed.known && !parsed.isZero) {
        return true;
      }
    }

    return false;
  }

  function tryClickAgeGate() {
    if (clickedAgeGate) return false;
    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 2000);
    if (!AGE_GATE_CONTEXT_RE.test(bodyText)) return false;

    const buttons = Array.from(document.querySelectorAll("button")).filter(T.isVisible);
    const continueBtn = buttons.find((btn) => CONTINUE_BTN_RE.test(T.normalizeText(btn.innerText)));
    if (continueBtn && !continueBtn.disabled) {
      clickedAgeGate = true;
      T.updateBanner("Подтверждаю возрастное предупреждение…", "info");
      T.reportEvent({ type: "STEP_UPDATE", step: "Прохожу экран возрастного ограничения…" });
      continueBtn.click();
      return true;
    }
    return false;
  }

  function detectSuccessOnStorePage() {
    const bodyText = T.normalizeText(document.body?.innerText || "");
    if (
      bodyText.includes("спасибо за покупку") ||
      bodyText.includes("thank you for buying") ||
      bodyText.includes("заказ подтвержден") ||
      bodyText.includes("заказ подтверждён") ||
      bodyText.includes("order confirmed")
    ) {
      return true;
    }
    return false;
  }

  async function tick() {
    if (finished) return;
    ticks += 1;

    // Периодически сверяем статус задачи с background
    const job = await T.getTabJob();
    if (!job || (job.launcher && job.launcher !== "egs")) {
      finished = true;
      return;
    }

    if (job.status !== "running") {
      passiveMode = true;
    }

    // 1. Всегда проверяем подтверждение покупки или статус «В библиотеке»
    if (detectSuccessOnStorePage()) {
      finished = true;
      T.updateBanner("Игра забрана!", "success");
      await T.reportEvent({ type: "CLAIMED" });
      return;
    }

    const ctaButtons = findPrimaryPurchaseButtons();
    const ownedBtn = ctaButtons.find((btn) => OWNED_RE.test(T.normalizeText(btn.innerText)));
    if (ownedBtn) {
      finished = true;
      if (clickedGet || passiveMode) {
        T.updateBanner("Игра теперь в библиотеке!", "success");
        await T.reportEvent({ type: "CLAIMED" });
      } else {
        T.updateBanner("Игра уже есть в библиотеке.", "success");
        await T.reportEvent({ type: "ALREADY_OWNED" });
      }
      return;
    }

    // В пассивном режиме НЕ совершаем никаких кликов — только ждём действий пользователя
    if (passiveMode) {
      return;
    }

    // 2. Детектор капчи / антибота — мгновенная пауза
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      T.updateBanner("Обнаружена проверка/капча — пройди её вручную.", "warn");
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    // 3. Проверка региональной недоступности
    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 2500);
    if (UNAVAILABLE_RE.test(bodyText)) {
      const reason =
        "Игра недоступна в регионе: для EGS включи VPN и используй аккаунт с регионом не РФ.";
      passiveMode = true;
      T.updateBanner(reason, "warn");
      await T.reportEvent({ type: "REGION_UNAVAILABLE", reason });
      return;
    }

    // 4. Экран возрастного ограничения (18+)
    if (tryClickAgeGate()) {
      return;
    }

    // 5. Проверяем, нет ли уже открытого iframe чекаута
    const checkoutIframe = document.querySelector(
      'iframe[src*="purchase"], iframe[src*="payment-website-pci.ol.epicgames.com"]'
    );
    if (checkoutIframe && T.isVisible(checkoutIframe)) {
      T.updateBanner("Окно оформления заказа открыто, проверяю цену 0…", "info");
      return;
    }

    // 6. Ищем кнопку «Получить» / «Get»
    if (clickedGet) {
      return;
    }

    const purchaseBtn =
      ctaButtons.find((btn) => btn.matches('[data-testid="purchase-cta-button"]')) ||
      ctaButtons[0];

    if (!purchaseBtn) {
      if (ticks > 3) {
        T.updateBanner("Жду загрузку кнопки получения…", "info");
      }
      return;
    }

    const btnText = T.normalizeText(purchaseBtn.innerText || purchaseBtn.textContent);

    if (PAID_CTA_RE.test(btnText)) {
      passiveMode = true;
      T.updateBanner("Кнопка ведёт на платную покупку — остановлено!", "warn");
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: `Найдена кнопка «${purchaseBtn.innerText.trim()}» вместо «Получить».`
      });
      return;
    }

    if (GET_RE.test(btnText) && !purchaseBtn.disabled && purchaseBtn.getAttribute("aria-disabled") !== "true") {
      if (hasNonZeroActivePriceNear(purchaseBtn)) {
        passiveMode = true;
        T.updateBanner("Обнаружена ненулевая цена — автоклик отменён.", "warn");
        await T.reportEvent({
          type: "NON_ZERO_PRICE",
          reason: "Рядом с кнопкой найдена ненулевая цена."
        });
        return;
      }

      clickedGet = true;
      T.updateBanner("Нажимаю «Получить»…", "info");
      await T.reportEvent({ type: "STEP_UPDATE", step: "Нажал «Получить», жду окно заказа…" });
      purchaseBtn.click();
    }
  }

  async function init() {
    const job = await T.getTabJob();
    if (!job || (job.launcher && job.launcher !== "egs")) return;

    passiveMode = job.status !== "running";
    if (passiveMode) {
      T.updateBanner("Ожидаю завершения оформления вручную…", "warn");
    } else {
      T.updateBanner(`Открыта «${job.gameTitle}», проверяю статус…`, "info");
    }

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
