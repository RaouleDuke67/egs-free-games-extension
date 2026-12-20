(function () {
  const T = globalThis.__EGS_TRACKER__;
  if (!T) return;

  const PLACE_ORDER_RE =
    /^(оформить заказ|разместить заказ|добавить в библиотеку|place order|add to library)$/i;
  const CHECKOUT_CONTEXT_RE =
    /(оформление покупки|оформление заказа|это бесплатно|it['’]s free|this is free|checkout|order summary|сводка заказа|оформить заказ|place order)/i;
  const SUCCESS_RE =
    /(спасибо за покупку|спасибо за заказ|thank you for buying|thank you for your order|order confirmed|заказ подтвержд[её]н|добавлено в библиотеку|added to your library|игра добавлена в библиотеку)/i;
  const ALREADY_OWNED_RE =
    /(вы уже владеете этим продуктом|you already own this item|already own this)/i;
  const TOTAL_LABEL_RE = /(итого|вы платите|к оплате|total|you pay|total price)/i;
  const EULA_AGREE_RE = /(соглас|agree|accept|лиценз|отказ|refund|услови)/i;
  const MARKETING_OPTIN_RE = /(почт|email|e-mail|рассылк|news|маркетинг|share your email)/i;

  let clickedPlaceOrder = false;
  let passiveMode = false;
  let finished = false;

  function isDedicatedCheckoutFrame() {
    const href = String(window.location?.href || "");
    return (
      window.top !== window ||
      /\/purchase(\b|\/|\?)/i.test(href) ||
      /ol\.epicgames\.com/i.test(href)
    );
  }

  function getCheckoutRootForButton(buttonEl) {
    if (isDedicatedCheckoutFrame()) {
      return document.body;
    }

    // 1. Сначала ищем ближайший явный диалог/модалку
    const explicitModal =
      buttonEl?.closest('[role="dialog"], [aria-modal="true"], [class*="checkout" i], [class*="purchase" i], [class*="modal" i]') ||
      null;
    if (explicitModal) return explicitModal;

    // 2. Иначе поднимаемся к ближайшему компактному предку, содержащему контекст чекаута
    let cur = buttonEl?.parentElement || null;
    for (let i = 0; i < 8 && cur && cur !== document.body; i += 1) {
      const txt = T.normalizeText(cur.innerText || "");
      if (txt.length <= 2500 && CHECKOUT_CONTEXT_RE.test(txt)) {
        return cur;
      }
      cur = cur.parentElement;
    }

    return document.body;
  }

  function findPlaceOrderButton() {
    const candidates = Array.from(
      document.querySelectorAll(
        'button.payment-btn, button[class*="payment-order-confirm"], button[type="button"], button[type="submit"], button, [role="button"]'
      )
    ).filter(T.isVisible);

    const matched = candidates.find((btn) =>
      PLACE_ORDER_RE.test(T.normalizeText(btn.innerText || btn.textContent))
    );
    if (!matched) return null;

    // Если мы на основной странице магазина (не во фрейме чекаута),
    // убеждаемся, что эта кнопка действительно находится в окне оформления покупки
    if (!isDedicatedCheckoutFrame()) {
      const root = getCheckoutRootForButton(matched);
      const rootText = T.normalizeText(root?.innerText || "");
      if (!CHECKOUT_CONTEXT_RE.test(rootText)) {
        return null;
      }
    }

    return matched;
  }

  /**
   * Строгая проверка итоговой суммы в окне оформления заказа.
   * Возвращает:
   * - "zero" — явно подтверждено, что к оплате 0 / бесплатно
   * - "nonzero" — найдена положительная сумма к оплате (> 0)
   * - "unknown" — не удалось достоверно определить итог (тогда НЕ кликаем!)
   */
  function verifyCheckoutTotalIsZero(placeOrderBtn) {
    const root = getCheckoutRootForButton(placeOrderBtn);

    // 1. Сначала пробуем распарсить специализированные блоки сводки заказа
    const summaryContainers = Array.from(
      root.querySelectorAll(
        "[class*='order-summary'], [class*='payment-summaries'], [class*='payment-order-summary'], [data-testid*='order-summary' i]"
      )
    ).filter(T.isVisible);

    for (const container of summaryContainers) {
      const verdict = T.evaluateCheckoutSummaryText(container.innerText);
      if (verdict !== "unknown") return verdict;
    }

    // 2. Проверяем точечные пары метка + значение (если вёрстка в две колонки без перевода строки)
    const priceValues = Array.from(
      root.querySelectorAll(".payment-price__value, [class*='price__value'], [data-testid*='total' i]")
    ).filter((el) => T.isVisible(el) && (el.innerText || "").trim().length <= 40);

    for (const valEl of priceValues) {
      const row = valEl.closest("div, li, tr, p") || valEl.parentElement;
      const rowText = T.normalizeText(row?.innerText || "");
      if (rowText.length <= 90 && TOTAL_LABEL_RE.test(rowText)) {
        const parsed = T.parsePriceValue(valEl.innerText);
        if (parsed.known) {
          return parsed.isZero ? "zero" : "nonzero";
        }
      }
    }

    // 3. Построчный анализ окна чекаута (работает и для классической сводки, и для нового экрана «0,00 TRY / Это бесплатно»)
    return T.evaluateCheckoutSummaryText(root?.innerText || "");
  }

  function checkRequiredEulaIfNeeded(placeOrderBtn) {
    const checkboxes = Array.from(
      document.querySelectorAll('input[type="checkbox"]')
    ).filter((cb) => {
      const label = cb.closest("label") || cb.parentElement;
      return label && T.isVisible(label);
    });

    for (const cb of checkboxes) {
      if (cb.checked) continue;
      const container = cb.closest("label") || cb.parentElement?.parentElement || cb.parentElement;
      const text = T.normalizeText(container?.innerText || "");

      // Никогда не подписываем пользователя на рекламную рассылку
      if (MARKETING_OPTIN_RE.test(text)) continue;

      if (EULA_AGREE_RE.test(text) && (placeOrderBtn.disabled || placeOrderBtn.getAttribute("aria-disabled") === "true")) {
        cb.click();
        return true;
      }
    }
    return false;
  }

  async function tick() {
    if (finished) return;

    const job = await T.getTabJob();
    if (!job || (job.launcher && job.launcher !== "egs")) {
      finished = true;
      return;
    }

    if (job.status !== "running") {
      passiveMode = true;
    }

    const bodyText = T.normalizeText(document.body?.innerText || "");

    // 1. Успешное оформление заказа (работает и в пассивном режиме, если пользователь прошёл капчу сам!)
    if ((isDedicatedCheckoutFrame() || clickedPlaceOrder) && SUCCESS_RE.test(bodyText)) {
      finished = true;
      await T.reportEvent({ type: "CLAIMED" });
      return;
    }

    if ((isDedicatedCheckoutFrame() || clickedPlaceOrder) && ALREADY_OWNED_RE.test(bodyText)) {
      finished = true;
      await T.reportEvent({ type: "ALREADY_OWNED" });
      return;
    }

    // В пассивном режиме ничего не кликаем
    if (passiveMode) {
      return;
    }

    // 2. Проверка капчи / антибота — мгновенная остановка
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    // 3. Кнопка «Оформить заказ» / «Добавить в библиотеку»
    if (clickedPlaceOrder) {
      return;
    }

    const placeOrderBtn = findPlaceOrderButton();
    if (!placeOrderBtn) return;

    const priceStatus = verifyCheckoutTotalIsZero(placeOrderBtn);
    if (priceStatus === "nonzero") {
      passiveMode = true;
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: "В окне оплаты сумма больше 0 — оформление остановлено!"
      });
      return;
    }

    if (priceStatus === "unknown") {
      passiveMode = true;
      await T.reportEvent({
        type: "MANUAL_REQUIRED",
        reason: "Не удалось однозначно подтвердить сумму 0 — проверь итог и подтверди вручную."
      });
      return;
    }

    // Если кнопка пока неактивна из-за обязательного чекбокса EULA — пробуем его отметить
    if (placeOrderBtn.disabled || placeOrderBtn.getAttribute("aria-disabled") === "true") {
      checkRequiredEulaIfNeeded(placeOrderBtn);
      return;
    }

    const btnLabel = (placeOrderBtn.innerText || placeOrderBtn.textContent || "Оформить заказ").trim();
    clickedPlaceOrder = true;
    await T.reportEvent({
      type: "STEP_UPDATE",
      step: `Итог 0 подтверждён — нажимаю «${btnLabel}»…`
    });
    placeOrderBtn.click();
  }

  async function init() {
    const job = await T.getTabJob();
    if (!job || (job.launcher && job.launcher !== "egs")) return;

    passiveMode = job.status !== "running";
    await tick();

    const timer = setInterval(async () => {
      if (finished) {
        clearInterval(timer);
        return;
      }
      await tick();
    }, 900);
  }

  init();
})();
