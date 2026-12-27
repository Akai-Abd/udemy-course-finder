const DEFAULT_API = "http://localhost:4000";

let courses = [];
let untouchedCourses = [];
let isEnrolling = false;

function normalizeApiBase(raw) {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_API;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function isDefaultOrigin(origin) {
  return (
    origin === "http://localhost:4000" ||
    origin === "http://localhost:4001" ||
    origin === "http://127.0.0.1:4000"
  );
}

async function ensureApiPermission(apiBase, allowPrompt = false) {
  const originPattern = `${new URL(apiBase).origin}/*`;
  if (isDefaultOrigin(new URL(apiBase).origin)) {
    return true;
  }
  if (!chrome.permissions) {
    return true;
  }
  const hasPermission = await chrome.permissions.contains({
    origins: [originPattern],
  });
  if (hasPermission) {
    return true;
  }
  if (!allowPrompt) {
    return false;
  }
  return chrome.permissions.request({ origins: [originPattern] });
}

document.addEventListener("DOMContentLoaded", async () => {
  const statTotal = document.getElementById("stat-total");
  const statNew = document.getElementById("stat-new");
  const statusText = document.getElementById("status-text");
  const btnBatch = document.getElementById("btn-batch-enroll");
  const btnOpen = document.getElementById("btn-open-tabs");
  const btnRefresh = document.getElementById("btn-refresh");
  const apiUrlInput = document.getElementById("api-url");
  const authPanel = document.getElementById("auth-panel");
  const authEmailInput = document.getElementById("auth-email");
  const authPasswordInput = document.getElementById("auth-password");
  const btnLogin = document.getElementById("btn-login");
  const btnLogout = document.getElementById("btn-logout");
  const progressBar = document.getElementById("progress-bar");
  const progressFill = document.getElementById("progress-fill");

  const stored = await chrome.storage.local.get([
    "apiUrl",
    "accessToken",
    "refreshToken",
    "openedCourseIds",
  ]);
  if (stored.apiUrl) apiUrlInput.value = stored.apiUrl;
  let accessToken = stored.accessToken || "";
  let refreshToken = stored.refreshToken || "";
  const openedIds = new Set(stored.openedCourseIds || []);

  function updateAuthUI() {
    authPanel.style.display = accessToken ? "none" : "block";
    btnLogout.style.display = accessToken ? "flex" : "none";
  }
  updateAuthUI();

  async function clearSession(message) {
    accessToken = "";
    refreshToken = "";
    courses = [];
    untouchedCourses = [];
    statTotal.textContent = "0";
    statNew.textContent = "0";
    await chrome.storage.local.remove(["accessToken", "refreshToken"]);
    updateAuthUI();
    if (message) statusText.textContent = message;
  }

  async function refreshSession(apiBase) {
    if (!refreshToken) return false;
    try {
      const res = await fetch(`${apiBase}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.accessToken) return false;
      accessToken = data.accessToken;
      refreshToken = data.refreshToken || refreshToken;
      await chrome.storage.local.set({ accessToken, refreshToken });
      return true;
    } catch {
      return false;
    }
  }

  async function apiFetch(apiBase, path, options = {}, retried = false) {
    const headers = {
      ...(options.headers || {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    };
    const res = await fetch(`${apiBase}${path}`, { ...options, headers });
    if (res.status === 401 && !retried && (await refreshSession(apiBase))) {
      return apiFetch(apiBase, path, options, true);
    }
    return res;
  }

  async function recordHistory(apiBase, courseId, action) {
    try {
      await apiFetch(apiBase, "/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ courseId, action }),
      });
    } catch (_) {}
  }

  apiUrlInput.addEventListener("change", async () => {
    const normalized = normalizeApiBase(apiUrlInput.value);
    if (!normalized) {
      statusText.textContent = "Enter a valid http(s) API URL.";
      return;
    }
    apiUrlInput.value = normalized;
    await chrome.storage.local.set({ apiUrl: normalized });
    const granted = await ensureApiPermission(normalized, false);
    if (!granted) {
      statusText.textContent = "Click Sign In or Refresh to allow access to this host.";
      return;
    }
    loadCourses(false);
  });

  btnLogin.addEventListener("click", async () => {
    const apiBase = normalizeApiBase(apiUrlInput.value);
    if (!apiBase) {
      statusText.textContent = "Enter a valid http(s) API URL.";
      return;
    }
    const email = authEmailInput.value.trim();
    const password = authPasswordInput.value;
    if (!email || !password) {
      statusText.textContent = "Enter email and password to sign in.";
      return;
    }
    btnLogin.disabled = true;
    statusText.textContent = "Signing in...";
    try {
      const granted = await ensureApiPermission(apiBase, true);
      if (!granted) {
        statusText.textContent = "Host permission denied for API endpoint.";
        return;
      }
      await chrome.storage.local.set({ apiUrl: apiBase });
      const res = await fetch(`${apiBase}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      accessToken = data.accessToken || "";
      refreshToken = data.refreshToken || "";
      await chrome.storage.local.set({ accessToken, refreshToken });
      authPasswordInput.value = "";
      updateAuthUI();
      await loadCourses(true);
    } catch (err) {
      statusText.textContent = `Sign in failed (${err.message})`;
    } finally {
      btnLogin.disabled = false;
    }
  });

  btnLogout.addEventListener("click", async () => {
    await clearSession("Signed out.");
  });

  async function loadCourses(allowPrompt = false) {
    if (!accessToken) {
      statusText.textContent = "Sign in to load today's free courses.";
      return;
    }
    const apiBase = normalizeApiBase(apiUrlInput.value);
    if (!apiBase) {
      statusText.textContent = "Enter a valid http(s) API URL.";
      return;
    }
    const granted = await ensureApiPermission(apiBase, allowPrompt);
    if (!granted) {
      statusText.textContent = "Host permission required. Click Refresh to allow.";
      return;
    }

    statusText.textContent = "Fetching active coupons...";
    try {
      const res = await apiFetch(
        apiBase,
        "/courses?limit=100&timeRange=today&expiryStatus=active"
      );
      if (res.status === 401) {
        await clearSession("Session expired. Please sign in again.");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      courses = data.data || [];

      try {
        const histRes = await apiFetch(apiBase, "/history?limit=100");
        if (histRes.ok) {
          const histData = await histRes.json();
          (histData.data || []).forEach((h) => openedIds.add(h.courseId));
          await chrome.storage.local.set({
            openedCourseIds: Array.from(openedIds),
          });
        }
      } catch (_) {}

      untouchedCourses = courses.filter((c) => !openedIds.has(c.id));

      statTotal.textContent = courses.length;
      statNew.textContent = untouchedCourses.length;
      statusText.textContent = `Found ${courses.length} courses (${untouchedCourses.length} new)`;
    } catch (err) {
      statusText.textContent = `Server offline (${err.message})`;
    }
  }

  // Open up to 15 untouched courses in background tabs and sync CLICKED history
  btnOpen.addEventListener("click", async () => {
    if (!untouchedCourses.length) {
      statusText.textContent = "No new courses to open!";
      return;
    }
    const apiBase = normalizeApiBase(apiUrlInput.value) || DEFAULT_API;
    const toOpen = untouchedCourses.slice(0, 15);
    for (const c of toOpen) {
      chrome.tabs.create({ url: c.couponUrl || c.udemyUrl, active: false });
      openedIds.add(c.id);
      recordHistory(apiBase, c.id, "CLICKED");
    }
    untouchedCourses = courses.filter((c) => !openedIds.has(c.id));
    await chrome.storage.local.set({ openedCourseIds: Array.from(openedIds) });
    statNew.textContent = untouchedCourses.length;
    statusText.textContent = `Opened ${toOpen.length} Udemy tabs in background!`;
  });

  // Safe auto-enroll: verifies Free/$0 signal before clicking enroll, then syncs ENROLLED history
  btnBatch.addEventListener("click", async () => {
    if (isEnrolling) return;
    if (!untouchedCourses.length) {
      statusText.textContent = "No new courses to enroll in!";
      return;
    }
    const apiBase = normalizeApiBase(apiUrlInput.value) || DEFAULT_API;

    isEnrolling = true;
    btnBatch.disabled = true;
    progressBar.style.display = "block";
    progressFill.style.width = "0%";

    const queue = [...untouchedCourses];
    const total = queue.length;
    let completed = 0;
    let enrolledCount = 0;
    let skippedCount = 0;

    for (const course of queue) {
      statusText.textContent = `Checking (${completed + 1}/${total}): ${course.title.slice(0, 22)}...`;
      const url = course.couponUrl || course.udemyUrl;
      let tab = null;

      try {
        tab = await chrome.tabs.create({ url, active: false });

        // Wait until tab finishes loading (bounded 12s)
        await new Promise((resolve) => {
          const timeout = setTimeout(() => {
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
          }, 12000);
          function listener(tabId, info) {
            if (tabId === tab.id && info.status === "complete") {
              clearTimeout(timeout);
              chrome.tabs.onUpdated.removeListener(listener);
              resolve();
            }
          }
          chrome.tabs.onUpdated.addListener(listener);
        });

        let outcome = { enrolled: false, reason: "script_failed" };
        try {
          const [injection] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: async () => {
              const isFreeToken = (text) =>
                /^(free|gratis|gratuito|gratuit|\$?\s*0([.,]00)?|€\s*0([.,]00)?|£\s*0([.,]00)?|₹\s*0([.,]00)?)$/i.test(
                  (text || "").trim()
                );

              const hasExpiredBanner = () => {
                const bodyText = (document.body?.innerText || "").toLowerCase();
                return (
                  bodyText.includes("this coupon has expired") ||
                  bodyText.includes("coupon code entered is not valid")
                );
              };

              const isVerifiedFree = () => {
                if (hasExpiredBanner()) return false;

                const twitterLabel = document.querySelector('meta[name="twitter:label2"]')?.getAttribute("content") || "";
                const twitterData = document.querySelector('meta[name="twitter:data2"]')?.getAttribute("content") || "";
                if (twitterLabel.toLowerCase().includes("price") && isFreeToken(twitterData)) {
                  return true;
                }

                const ogPrice = document.querySelector('meta[property="og:price:amount"]')?.getAttribute("content");
                if (ogPrice !== null && ogPrice !== undefined && isFreeToken(ogPrice)) {
                  return true;
                }

                const priceNodes = document.querySelectorAll(
                  '[data-purpose="course-price-text"], [data-purpose="price-text-container"], [data-purpose="discount-percentage"]'
                );
                for (const node of priceNodes) {
                  const text = (node.textContent || "").toLowerCase();
                  if (text.includes("100% off") || text.includes("free") || isFreeToken(text)) {
                    return true;
                  }
                }
                return false;
              };

              const findEnrollButton = () => {
                const buttons = Array.from(document.querySelectorAll("button"));
                return buttons.find((b) => {
                  const text = (b.innerText || "").toLowerCase();
                  return (
                    text.includes("enroll now") ||
                    text.includes("inscríbete") ||
                    text.includes("s'inscrire")
                  );
                });
              };

              // Poll briefly for dynamic Udemy buy box hydration (up to 6s)
              for (let attempt = 0; attempt < 12; attempt++) {
                if (hasExpiredBanner()) {
                  return { enrolled: false, reason: "expired" };
                }
                const btn = findEnrollButton();
                if (btn) {
                  if (!isVerifiedFree()) {
                    return { enrolled: false, reason: "price_not_verified_free" };
                  }
                  btn.click();
                  return { enrolled: true, reason: "clicked" };
                }
                await new Promise((r) => setTimeout(r, 500));
              }
              return { enrolled: false, reason: "button_not_found" };
            },
          });
          outcome = injection?.result || outcome;
        } catch (_) {}

        if (outcome.enrolled) {
          enrolledCount++;
          openedIds.add(course.id);
          await recordHistory(apiBase, course.id, "ENROLLED");
          await new Promise((r) => setTimeout(r, 1800));
        } else {
          skippedCount++;
        }

        if (tab?.id) {
          await chrome.tabs.remove(tab.id).catch(() => {});
        }
      } catch (e) {
        skippedCount++;
        console.error(e);
        if (tab?.id) {
          await chrome.tabs.remove(tab.id).catch(() => {});
        }
      }

      completed++;
      progressFill.style.width = `${Math.round((completed / total) * 100)}%`;
      statNew.textContent = Math.max(0, total - enrolledCount);
    }

    untouchedCourses = courses.filter((c) => !openedIds.has(c.id));
    await chrome.storage.local.set({ openedCourseIds: Array.from(openedIds) });
    statNew.textContent = untouchedCourses.length;
    statusText.textContent = `Done: ${enrolledCount} enrolled, ${skippedCount} skipped (unverified/unavailable).`;
    progressBar.style.display = "none";
    btnBatch.disabled = false;
    isEnrolling = false;
  });

  btnRefresh.addEventListener("click", () => loadCourses(true));

  // Initial load without prompting for permission outside user gesture
  loadCourses(false);
});
