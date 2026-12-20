(function () {
  const T = globalThis.__FREE_TRACKER__ || globalThis.__EGS_TRACKER__;
  if (!T) return;

  const OWNED_TEXT_RE =
    /(добавлен[аоы]?\s+(на\s+ваш\s+аккаунт|в\s+вашу\s+библиотеку)|added\s+to\s+your\s+(steam\s+)?(account|library)|уже\s+находится\s+в\s+вашей\s+библиотеке|is\s+already\s+in\s+your\s+steam\s+library|уже\s+в\s+библиотеке)/i;
  const STEAM_ERROR_MODAL_RE =
    /(произошла ошибка|problem adding this product|there was a problem adding|не удалось добавить|failed to add|требуется.*основн|requires the base game)/i;
  const UNAVAILABLE_RE =
    /(данный товар недоступен в вашем регионе|this item is currently unavailable in your region|ошибка при обработке вашего запроса)/i;
  const CLAIM_BTN_EXACT_RE =
    /^(добавить на аккаунт|добавить в библиотеку|add to account|add to library)$/i;
  const LAUNCH_LINK_RE = /(steam:\/\/|ShowGotSteamModal)/i;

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

  function checkBlockHasExplicitZeroPrice(block) {
    const priceEls = block.querySelectorAll(
      ".discount_final_price, .game_purchase_price, .price"
    );
    for (const el of priceEls) {
      if (!T.isVisible(el) || T.isStruckThrough(el)) continue;
      const parsed = T.parsePriceValue(el.innerText || el.textContent);
      if (parsed.known && parsed.isZero) {
        return true;
      }
    }
    return false;
  }

  function isSteamLaunchLink(el) {
    if (!el || typeof el.getAttribute !== "function") return false;
    const href = String(el.getAttribute("href") || "");
    const onclick = String(el.getAttribute("onclick") || "");
    if (LAUNCH_LINK_RE.test(href) || LAUNCH_LINK_RE.test(onclick)) return true;

    const parentLink = typeof el.closest === "function" ? el.closest("a") : null;
    if (parentLink && parentLink !== el) {
      const pHref = String(parentLink.getAttribute("href") || "");
      const pOnclick = String(parentLink.getAttribute("onclick") || "");
      if (LAUNCH_LINK_RE.test(pHref) || LAUNCH_LINK_RE.test(pOnclick)) return true;
    }

    return false;
  }

  function findClaimButtonInBlock(block, selectors) {
    const candidates = Array.from(block.querySelectorAll(selectors)).filter(T.isVisible);
    return (
      candidates.find((btn) => {
        if (isSteamLaunchLink(btn)) return false;
        const txt = T.normalizeText(btn.innerText || btn.textContent);
        return CLAIM_BTN_EXACT_RE.test(txt);
      }) || null
    );
  }

  const STEAM_CLAIM_SELECTORS =
    ".btn_blue_steamui, .btn_green_steamui, .btnv6_blue_hoverfade, a, button, span[onclick], div[onclick], [role='button'], .btn_addtocart > *";

  /**
   * Ищет безопасную кнопку добавления бесплатной игры/DLC в Steam:
   * 1) Блок с form[action*="/freelicense/addfreelicense"] (временная -100% акция);
   * 2) Блок бесплатной игры/DLC (game_area_purchase_section_free или явная цена 0/Бесплатно/Free)
   *    с кнопкой строго «Добавить в библиотеку» / «Добавить на аккаунт» (любой тег: span/a/button/div, без steam:// и «Загрузить»).
   */
  function findFreeClaimTarget() {
    // 1. Временная раздача (-100%) с формой addfreelicense
    const forms = Array.from(
      document.querySelectorAll('form[action*="/freelicense/addfreelicense"]')
    );
    for (const form of forms) {
      const block = form.closest(".game_area_purchase_game") || form.parentElement;
      if (!block || !T.isVisible(block)) continue;
      if (checkBlockHasNonZeroPrice(block)) {
        return { error: "nonzero", block };
      }
      const btn = findClaimButtonInBlock(block, STEAM_CLAIM_SELECTORS);
      if (btn) return { btn, block, kind: "freelicense" };
    }

    // 2. Бесплатная игра / DLC с кнопкой «Добавить в библиотеку»
    const purchaseBlocks = Array.from(
      document.querySelectorAll(".game_area_purchase_game")
    ).filter(T.isVisible);

    for (const block of purchaseBlocks) {
      const labelledBy = String(block.getAttribute("aria-labelledby") || "");
      const isFreeSection =
        /game_area_purchase_section_free/i.test(labelledBy) ||
        checkBlockHasExplicitZeroPrice(block);
      if (!isFreeSection) continue;
      if (checkBlockHasNonZeroPrice(block)) continue;

      const btn = findClaimButtonInBlock(block, STEAM_CLAIM_SELECTORS);
      if (btn) return { btn, block, kind: "free_library" };
    }

    return null;
  }

  function hasOnlyDownloadButton() {
    const freeBtn = document.querySelector("#freeGameBtn a, a[href*='ShowGotSteamModal'], a[href^='steam://']");
    return Boolean(freeBtn && T.isVisible(freeBtn));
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

  function inspectVisibleSteamModal() {
    const modals = Array.from(document.querySelectorAll(".newmodal")).filter(T.isVisible);
    for (const modal of modals) {
      const txt = T.normalizeText(modal.innerText || modal.textContent);
      if (!txt) continue;
      if (OWNED_TEXT_RE.test(txt)) return { status: "success", text: txt };
      if (STEAM_ERROR_MODAL_RE.test(txt)) return { status: "error", text: txt };
    }
    return null;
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

    // 1. Проверка результата в модальном окне Steam после клика
    if (clickedAdd) {
      const modalState = inspectVisibleSteamModal();
      if (modalState?.status === "success") {
        finished = true;
        T.updateBanner("Steam: игра/DLC добавлена на аккаунт!", "success");
        await T.reportEvent({ type: "CLAIMED" });
        return;
      }
      if (modalState?.status === "error") {
        passiveMode = true;
        const snippet = String(modalState.text || "").slice(0, 180).trim();
        const reason = snippet
          ? `Steam вернул ошибку: ${snippet}`
          : "Steam вернул ошибку при добавлении (для DLC может требоваться базовая игра).";
        T.updateBanner(reason, "warn");
        await T.reportEvent({
          type: "MANUAL_REQUIRED",
          reason
        });
        return;
      }
    }

    // 2. Успех или уже в библиотеке
    if (isAlreadyOwned()) {
      finished = true;
      if (clickedAdd || passiveMode) {
        T.updateBanner("Steam: продукт добавлен на аккаунт!", "success");
        await T.reportEvent({ type: "CLAIMED" });
      } else {
        T.updateBanner("Steam: продукт уже есть в библиотеке.", "success");
        await T.reportEvent({ type: "ALREADY_OWNED" });
      }
      return;
    }

    if (passiveMode) return;

    // 3. Капча / антибот
    const captcha = T.detectCaptchaOrChallenge();
    if (captcha.detected) {
      passiveMode = true;
      T.updateBanner("Steam: обнаружена проверка/капча — пройди вручную.", "warn");
      await T.reportEvent({ type: "CAPTCHA_DETECTED", reason: captcha.reason });
      return;
    }

    // 4. Проверка региональной недоступности
    const bodyText = T.normalizeText(document.body?.innerText || "").slice(0, 3000);
    if (UNAVAILABLE_RE.test(bodyText)) {
      passiveMode = true;
      T.updateBanner("Steam: продукт недоступен в регионе аккаунта.", "warn");
      await T.reportEvent({ type: "REGION_UNAVAILABLE" });
      return;
    }

    // 5. Экран возрастной проверки
    if (tryPassAgeGate()) return;

    // 6. Требуется вход в Steam
    if (isLoggedOut()) {
      passiveMode = true;
      T.updateBanner("Steam: требуется вход в аккаунт.", "warn");
      await T.reportEvent({ type: "LOGIN_REQUIRED" });
      return;
    }

    if (clickedAdd) return;

    // 7. Поиск бесплатной кнопки добавления (addfreelicense ИЛИ бесплатная «Добавить в библиотеку»)
    const target = findFreeClaimTarget();
    if (target?.error === "nonzero") {
      passiveMode = true;
      T.updateBanner("Steam: обнаружена ненулевая цена — автоклик отменён.", "warn");
      await T.reportEvent({
        type: "NON_ZERO_PRICE",
        reason: "В блоке покупки Steam указана ненулевая цена."
      });
      return;
    }

    if (!target?.btn) {
      if (ticks > 4) {
        if (hasOnlyPaidCartButton()) {
          passiveMode = true;
          T.updateBanner("Steam: бесплатная раздача не найдена (только платная покупка).", "warn");
          await T.reportEvent({
            type: "NON_ZERO_PRICE",
            reason: "На странице Steam нет бесплатной кнопки добавления — автоклик отменён."
          });
        } else if (hasOnlyDownloadButton()) {
          passiveMode = true;
          T.updateBanner(
            "Steam: доступна только кнопка «Загрузить» — забери вручную.",
            "warn"
          );
          await T.reportEvent({
            type: "MANUAL_REQUIRED",
            reason:
              "На странице Steam нет кнопки «Добавить в библиотеку» — доступно только «Загрузить»."
          });
        } else {
          T.updateBanner("Steam: жду кнопку «Добавить в библиотеку»…", "info");
        }
      }
      return;
    }

    const btnText = (target.btn.innerText || target.btn.textContent || "Добавить").trim();
    clickedAdd = true;
    T.updateBanner(`Steam: нажимаю «${btnText}»…`, "info");
    await T.reportEvent({
      type: "STEP_UPDATE",
      step: `Нажал «${btnText}» в Steam, жду подтверждения…`
    });
    target.btn.click();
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
