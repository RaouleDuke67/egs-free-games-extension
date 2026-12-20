(function () {
  const T = globalThis.__FREE_TRACKER__ || globalThis.__EGS_TRACKER__;
  if (!T) return;

  const OWNED_TEXT_RE =
    /(успешно добавлено на ваш аккаунт|has been added to your account|этот продукт уже находится в вашей библиотеке|is already in your steam library|уже в библиотеке)/i;
  const UNAVAILABLE_RE =
    /(данный товар недоступен в вашем регионе|this item is currently unavailable in your region|ошибка при обработке вашего запроса)/i;
  const ADD_FREE_BTN_RE =
    /(добавить на аккаунт|add to account|установить|бесплатно|free)/i;

  let clickedAgeGate = false;
  let clickedAdd = false;
  let passiveMode = false;
  let finished = false;
  let ticks = 0;

  function isAlreadyOwned() {
    const ownedBlock = document.querySelector(".game_area_already_owned");
    if (ownedBlock && T.isVisible(ownedBlock)) return true;

    const bodyText = T.normalizeText(document.body?.innerText || "");
    if (OWNED_TEXT_RE.test(bodyText)) return true;

    return false;
  }

  function isLoggedOut() {
    const accountMenu = document.querySelector("#account_pulldown");
    if (accountMenu && T.isVisible(accountMenu)) return false;

    const loginLink = document.querySelector('a.global_action_link[href*="/login"]');
    if (loginLink && T.isVisible(loginLink)) return true;

    return false;
  }

  function tryPassAgeGate() {
    if (clickedAgeGate) return false;
    if (!/\/agecheck\//i.test(window.location.pathname || "")) return false;

    const yearSelect = document.querySelector("#ageYear");
    if (yearSelect && T.isVisible(yearSelect)) {
      yearSelect.value = "1995";
      yearSelect.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const viewBtn = document.querySelector("#view_product_page_btn, a[onclick*='ViewProductPage']");
    if (viewBtn && T.isVisible(viewBtn)) {
      clickedAgeGate = true;
      T.updateBanner("Steam: подтверждаю возраст…", "info");
      T.reportEvent({ type: "STEP_UPDATE", step: "Прохожу возрастную проверку Steam…" });
      viewBtn.click();
      return true;
    }
    return false;
  }

  function checkBlockHasNonZeroPrice(block) {
    const priceEls = block.querySelectorAll(
      ".discount_final_price, .game_purchase_price, .price"
    );
    for (const el of priceEls) {
      if (!T.isVisible(el) || T.isStruckThrough(el)) continue;
      const parsed = T.parsePriceValue(el.innerText || el.textContent);
      if (parsed.known && !parsed.isZero) {
        return true;
      }
    }
    return false;
  }

  function findFreeLicenseBlock() {
    const forms = Array.from(
      document.querySelectorAll('form[action*="/freelicense/addfreelicense"]')
    );
    for (const form of forms) {
      const block = form.closest(".game_area_purchase_game") || form.parentElement;
      if (block && T.isVisible(block)) {
        return block;
      }
    }
    return null;
  }

  function hasOnlyPaidCartButton() {
    const paidForms = Array.from(
      document.querySelectorAll('form[action*="/cart/"], a[href*="addToCart"]')
    ).filter((el) => {
      const block = el.closest(".game_area_purchase_game");
      return block && T.isVisible(block);
    });
    return paidForms.length > 0;
  }

  async function tick() {
    if (finished) return;
    ticks += 1;

    const job = await T.getTabJob();
    if (!job || job.launcher !== "steam") {
      finished = true;
      return;
    }

    if (job.status !== "running") {
      passiveMode = true;
    }

    // 1. Успех или уже в библиотеке
    if (isAlreadyOwned()) {
      finished = true;
      if (clickedAdd || passiveMode) {
        T.updateBanner("Steam: игра добавлена на аккаунт!", "success");
        await T.reportEvent({ type: "CLAIMED" });
      } else {
        T.updateBanner("Steam: игра уже есть в библиотеке.", "success");
        await T.reportEvent({ type: "ALREADY_OWNED" });
      }
      return;
    }

    if (passiveMode) return;

    // 2. Капча / антибот
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      T.updateBanner("Steam: обнаружена проверка/капча — пройди вручную.", "warn");
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    // 3. Проверка региональной недоступности
    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 3000);
    if (UNAVAILABLE_RE.test(bodyText)) {
      passiveMode = true;
      T.updateBanner("Steam: продукт недоступен в регионе аккаунта.", "warn");
      await T.reportEvent({ type: "REGION_UNAVAILABLE" });
      return;
    }

    // 4. Экран возрастной проверки
    if (tryPassAgeGate()) return;

    // 5. Требуется вход в Steam
    if (isLoggedOut()) {
      passiveMode = true;
      T.updateBanner("Steam: требуется вход в аккаунт.", "warn");
      await T.reportEvent({ type: "LOGIN_REQUIRED" });
      return;
    }

    if (clickedAdd) return;

    // 6. Ищем строго блок бесплатной лицензии (addfreelicense)
    const freeBlock = findFreeLicenseBlock();
    if (!freeBlock) {
      if (ticks > 3 && hasOnlyPaidCartButton()) {
        passiveMode = true;
        T.updateBanner("Steam: бесплатная раздача не найдена (только платная покупка).", "warn");
        await T.reportEvent({
          type: "NON_ZERO_PRICE",
          reason: "На странице Steam нет формы бесплатной лицензии — автоклик отменён."
        });
      }
      return;
    }

    if (checkBlockHasNonZeroPrice(freeBlock)) {
      passiveMode = true;
      T.updateBanner("Steam: обнаружена ненулевая цена — автоклик отменён.", "warn");
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: "В блоке покупки Steam указана ненулевая цена."
      });
      return;
    }

    const candidates = Array.from(
      freeBlock.querySelectorAll("a.btn_green_steamui, button, a[href*='addToCart']")
    ).filter(T.isVisible);

    const addBtn = candidates.find((btn) =>
      ADD_FREE_BTN_RE.test(T.normalizeText(btn.innerText || btn.textContent))
    );

    if (!addBtn) {
      if (ticks > 3) {
        T.updateBanner("Steam: жду кнопку «Добавить на аккаунт»…", "info");
      }
      return;
    }

    clickedAdd = true;
    T.updateBanner("Steam: добавляю бесплатную лицензию на аккаунт…", "info");
    await T.reportEvent({ type: "STEP_UPDATE", step: "Нажал «Добавить на аккаунт» в Steam…" });
    addBtn.click();
  }

  async function init() {
    const job = await T.getTabJob();
    if (!job || job.launcher !== "steam") return;

    passiveMode = job.status !== "running";
    T.updateBanner(
      passiveMode
        ? "Steam: ожидаю завершения вручную…"
        : `Steam: открыта «${job.gameTitle}», проверяю раздачу…`,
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
