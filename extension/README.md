# 🧩 Udemy Course Finder Assistant (Browser Extension)

A lightweight Chromium & Firefox extension to 1-click batch enroll in fresh Udemy coupons directly from your Udemy Course Finder dashboard.

---

## 🚀 Installation (1 Minute)

1. Open your browser's extension manager:
   - **Chrome / Brave**: `chrome://extensions`
   - **Edge**: `edge://extensions`
2. Turn **ON** the **"Developer mode"** toggle (usually in top-right or sidebar).
3. Click **"Load unpacked"**.
4. Select this directory: `/media/akai/NFORCE/Udemy Course Finder/extension`
5. Pin the **Udemy Course Finder Assistant** icon to your browser toolbar!

---

## ⚡ How to Use

1. Ensure you are **logged into Udemy** (`udemy.com`) in your browser.
2. Click the extension icon on your toolbar.
3. Enter your Course Finder API endpoint (default `http://localhost:4000`) and sign in. For deployed HTTPS or custom hosts, the extension requests host permission on demand via `optional_host_permissions`.
4. You'll see:
   - **Today's Free**: Fresh courses discovered today.
   - **Untouched**: Courses you haven't opened/enrolled yet (synced with `/history`).
5. Click:
   - **⚡ 1-Click Auto-Enroll All**: Opens each course in the background, verifies a Free / 100%-off signal (fails closed if price cannot be verified or coupon is expired), clicks enroll, syncs `ENROLLED` to `/history`, and closes the tab.
   - **🌐 Open All in Tabs**: Opens up to 15 untouched course tabs at once and logs `CLICKED` history.
