(function () {
  if (globalThis.__EGS_TRACKER__) return;

  function normalizeText(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      parseFloat(style.opacity || "1") === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function isStruckThrough(el) {
    let cur = el;
    for (let i = 0; i < 4 && cur && cur instanceof Element; i += 1) {
      if (cur.tagName === "S" || cur.tagName === "DEL") return true;
      const deco = window.getComputedStyle(cur).textDecorationLine || "";
      if (deco.includes("line-through")) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  /**
   * Проверяет строку цены. Возвращает:
   * - { known: true, isZero: true } если цена точно 0 / Бесплатно / Free
   * - { known: true, isZero: false, amount } если обнаружена ненулевая цена
   * - { known: false } если строка не похожа на цену
   */
  function parsePriceValue(rawText) {
    const text = normalizeText(rawText);
    if (!text) return { known: false };

    if (
      /^(бесплатно|free|gratis|gratuit|kostenlos)$/i.test(text) ||
      /(^|\s)(бесплатно|free)(\s|$)/i.test(text)
    ) {
      // Убедимся, что рядом нет ненулевого числа (например, "Free trial $9.99")
      const digits = text.match(/\d[\d\s.,]*/g) || [];
      const hasNonZero = digits.some((d) => {
        const num = parseFloat(d.replace(/\s+/g, "").replace(",", "."));
        return !Number.isNaN(num) && num > 0;
      });
      if (!hasNonZero) {
        return { known: true, isZero: true, amount: 0 };
      }
    }

    // Ищем числа, похожие на цену (с валютой или просто 0 / 0.00 / 0,00)
    const numericMatches = text.match(/\d+(?:[\s.,]\d+)*/g);
    if (!numericMatches || numericMatches.length === 0) {
      return { known: false };
    }

    // Разбираем последнее или единственное число в строке цены
    // Удаляем пробелы-разделители тысяч и нормализуем запятую
    let parsedAny = false;
    let maxVal = 0;

    for (const token of numericMatches) {
      const compact = token.replace(/\s+/g, "");
      // Определяем, является ли точка/запятая десятичной или разделителем тысяч
      let normalized = compact;
      if (/^\d{1,3}(,\d{3})+$/.test(compact)) {
        normalized = compact.replace(/,/g, "");
      } else if (/^\d{1,3}(\.\d{3})+$/.test(compact)) {
        normalized = compact.replace(/\./g, "");
      } else {
        normalized = compact.replace(/,/g, ".");
      }

      const val = parseFloat(normalized);
      if (!Number.isNaN(val)) {
        parsedAny = true;
        if (val > maxVal) maxVal = val;
      }
    }

    if (!parsedAny) return { known: false };
    return {
      known: true,
      isZero: maxVal === 0,
      amount: maxVal
    };
  }

  /**
   * Извлекает итоговую сумму из текста блока оплаты (по строкам).
   * Поддерживает оба формата чекаута EGS:
   * 1) классическая сводка (Цена / Скидка / Итого 0,00 ₽ / Total $0.00);
   * 2) новый экран бесплатной игры (0,00 TRY + «Это бесплатно. Добавьте это в свою библиотеку...»).
   * Возвращает: "zero" | "nonzero" | "unknown".
   */
  function evaluateCheckoutSummaryText(rawText) {
    const lines = String(rawText || "")
      .replace(/\u00a0/g, " ")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean);

    const totalLineRe =
      /^(итого|вы платите|к оплате|total price|order total|total|you pay)(?=$|[\s:–—-])/i;

    // 1. Классический формат со строкой Итого / Total
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!totalLineRe.test(line)) continue;

      // Случай 1: сумма в этой же строке, например "Итого: 0,00 ₽" или "Total $0.00"
      const rest = line.replace(totalLineRe, "").replace(/^[:\s-]+/, "").trim();
      if (rest) {
        const parsedInline = parsePriceValue(rest);
        if (parsedInline.known) {
          return parsedInline.isZero ? "zero" : "nonzero";
        }
      }

      // Случай 2: сумма на следующей строке, например "Total\n$0.00"
      if (i + 1 < lines.length) {
        const parsedNext = parsePriceValue(lines[i + 1]);
        if (parsedNext.known) {
          return parsedNext.isZero ? "zero" : "nonzero";
        }
      }
    }

    // 2. Новый упрощённый экран бесплатного оформления EGS (2025/2026):
    //    "0,00 TRY" + "Это бесплатно. Добавьте это в свою библиотеку..." / "It's free. Add it to your library..."
    const joined = lines.join("\n").toLowerCase();
    const hasFreeCopy =
      /(это бесплатно|it['’]s free|this is free|бесплатно\.\s*добавьте|free\.\s*add it to your library)/i.test(
        joined
      );

    // Ищем любые валютные суммы в тексте (игнорируя обычные числа вроде «старше 18»)
    const currencyAmountRe =
      /(?:([₽$€£₴₸¥₩₺₹])\s*(\d+(?:[\s.,]\d+)*)|(\d+(?:[\s.,]\d+)*)\s*(₽|\$|€|£|₴|₸|¥|₩|₺|₹|usd|eur|rub|try|uah|kzt|gbp|pln|cad|aud|brl|jpy|krw|inr|chf|mxn|zł|tl|руб\.?)(?=$|[\s.,;:!?)]))/gi;

    let foundZeroCurrency = false;
    let foundNonZeroCurrency = false;

    for (const line of lines) {
      // Пропускаем строки со скидкой или старой ценой, если вдруг попались
      if (/(скидк|discount|обычн|regular)/i.test(line)) continue;
      currencyAmountRe.lastIndex = 0;
      let match;
      while ((match = currencyAmountRe.exec(line)) !== null) {
        const numericPart = match[2] || match[3] || "";
        const parsed = parsePriceValue(numericPart);
        if (!parsed.known) continue;
        if (parsed.isZero) {
          foundZeroCurrency = true;
        } else {
          foundNonZeroCurrency = true;
        }
      }
    }

    if (foundNonZeroCurrency) {
      return "nonzero";
    }

    if (hasFreeCopy && foundZeroCurrency) {
      return "zero";
    }

    if (hasFreeCopy) {
      // Если явно написано «Это бесплатно. Добавьте это в свою библиотеку...» и нет ни одной валютной суммы > 0
      return "zero";
    }

    return "unknown";
  }

  /**
   * Детектирует видимые капчи / anti-bot проверки (hCaptcha, Arkose/FunCaptcha,
   * Cloudflare Turnstile / Challenge, reCAPTCHA, Talon).
   * Ничего не кликает и не обходит — используется только чтобы немедленно
   * остановить автоматизацию и позвать пользователя.
   */
  function detectCaptchaOrChallenge() {
    const captchaUrlRe =
      /(hcaptcha|arkoselabs|funcaptcha|turnstile|challenges\.cloudflare|recaptcha|\/captcha|talon.*challenge|challenge-platform)/i;

    // 1. Проверяем видимые iframe капч/челленджей
    const iframes = document.querySelectorAll("iframe");
    for (const frame of iframes) {
      const meta = `${frame.src || ""} ${frame.title || ""} ${frame.id || ""} ${frame.name || ""}`;
      if (!captchaUrlRe.test(meta)) continue;
      const rect = frame.getBoundingClientRect();
      const style = window.getComputedStyle(frame);
      if (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        parseFloat(style.opacity || "1") > 0 &&
        rect.width >= 40 &&
        rect.height >= 40
      ) {
        return { detected: true, reason: `iframe: ${frame.title || frame.src || "captcha"}` };
      }
    }

    // 2. Проверяем видимые контейнеры капчи
    const captchaSelectors = [
      "[id*='hcaptcha' i]",
      "[class*='h-captcha' i]",
      "[id*='arkose' i]",
      "[id*='funcaptcha' i]",
      "[id*='turnstile' i]",
      "[id*='cf-challenge' i]",
      "[class*='challenge-form' i]",
      "[data-testid*='captcha' i]"
    ];

    for (const sel of captchaSelectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (!isVisible(node)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width >= 40 && rect.height >= 40) {
          return { detected: true, reason: `element: ${sel}` };
        }
      }
    }

    // 3. Проверяем полноэкранный челлендж (Cloudflare / антибот)
    const title = normalizeText(document.title);
    if (
      title.includes("just a moment") ||
      title.includes("attention required") ||
      title.includes("один момент") ||
      title.includes("проверка браузера")
    ) {
      return { detected: true, reason: `title: ${document.title}` };
    }

    const bodyText = normalizeText(document.body?.innerText || "").slice(0, 1500);
    if (
      bodyText.includes("verify you are human") ||
      bodyText.includes("подтвердите, что вы человек") ||
      bodyText.includes("complete the security check") ||
      bodyText.includes("пройдите проверку безопасности") ||
      bodyText.includes("please solve this puzzle") ||
      bodyText.includes("решите эту головоломку")
    ) {
      return { detected: true, reason: "challenge text" };
    }

    return { detected: false, reason: "" };
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  async function getTabJob() {
    const res = await sendRuntimeMessage({ type: "GET_TAB_JOB" });
    return res && res.active ? res : null;
  }

  async function reportEvent(payload) {
    return sendRuntimeMessage({ type: "CLAIM_EVENT", payload });
  }

  // Плавающая плашка статуса (показывается ТОЛЬКО на вкладке, открытой расширением)
  const BANNER_ID = "__egs_tracker_status_banner__";

  function updateBanner(text, variant = "info") {
    if (window.top !== window) return;
    if (!document.body) return;

    let banner = document.getElementById(BANNER_ID);
    if (!banner) {
      banner = document.createElement("div");
      banner.id = BANNER_ID;
      Object.assign(banner.style, {
        position: "fixed",
        right: "16px",
        bottom: "16px",
        zIndex: "2147483647",
        maxWidth: "360px",
        padding: "12px 14px",
        borderRadius: "10px",
        fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
        fontSize: "13px",
        lineHeight: "1.4",
        color: "#f8fafc",
        background: "#111827",
        border: "1px solid rgba(255,255,255,0.16)",
        boxShadow: "0 12px 30px rgba(0,0,0,0.45)",
        display: "flex",
        alignItems: "center",
        gap: "10px"
      });

      const dot = document.createElement("span");
      dot.dataset.role = "dot";
      Object.assign(dot.style, {
        width: "10px",
        height: "10px",
        borderRadius: "999px",
        flexShrink: "0",
        background: "#3b82f6"
      });

      const msg = document.createElement("span");
      msg.dataset.role = "text";
      msg.style.flex = "1";

      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.textContent = "Стоп";
      Object.assign(stopBtn.style, {
        background: "rgba(255,255,255,0.12)",
        color: "#fff",
        border: "none",
        borderRadius: "6px",
        padding: "4px 9px",
        fontSize: "12px",
        cursor: "pointer",
        flexShrink: "0"
      });
      stopBtn.addEventListener("click", async () => {
        await sendRuntimeMessage({ type: "STOP_CLAIM", closeTab: false });
        banner.remove();
      });

      banner.appendChild(dot);
      banner.appendChild(msg);
      banner.appendChild(stopBtn);
      document.body.appendChild(banner);
    }

    const colors = {
      info: { border: "#3b82f6", dot: "#3b82f6" },
      warn: { border: "#f59e0b", dot: "#f59e0b" },
      success: { border: "#10b981", dot: "#10b981" }
    };
    const palette = colors[variant] || colors.info;
    banner.style.borderColor = palette.border;
    const dot = banner.querySelector("[data-role='dot']");
    const msg = banner.querySelector("[data-role='text']");
    if (dot) dot.style.background = palette.dot;
    if (msg) msg.textContent = `Free Tracker: ${text}`;
  }

  const trackerApi = {
    normalizeText,
    isVisible,
    isStruckThrough,
    parsePriceValue,
    evaluateCheckoutSummaryText,
    detectCaptchaOrChallenge,
    getTabJob,
    reportEvent,
    updateBanner
  };

  globalThis.__EGS_TRACKER__ = trackerApi;
  globalThis.__FREE_TRACKER__ = trackerApi;
})();
