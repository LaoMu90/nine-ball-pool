/**
 * NineBall Pool — Firebase Configuration
 *
 * HƯỚNG DẪN CẤU HÌNH NHANH (miễn phí trên Firebase Spark Plan):
 * 1. Vào https://console.firebase.google.com -> Tạo project (hoặc chọn project có sẵn).
 * 2. Bật Authentication -> Sign-in method -> Google (Enable).
 * 3. Vào Authentication -> Settings -> Authorized domains -> Thêm domain GitHub Pages của bạn
 *    (ví dụ: "ten-tai-khoan.github.io" — KHÔNG ghi https://).
 * 4. Bật Cloud Firestore -> Create database (Standard / Production mode) -> Dán nội dung file
 *    `firestore.rules` vào tab Rules và bấm Publish.
 * 5. Vào Project Settings -> Your apps -> Add Web App (</>) -> Copy `firebaseConfig` dán vào bên dưới!
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  // Thay thế các giá trị bên dưới bằng firebaseConfig của dự án Firebase của bạn:
  const DEFAULT_FIREBASE_CONFIG = {
    apiKey: 'YOUR_FIREBASE_API_KEY',
    authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
    projectId: 'YOUR_PROJECT_ID',
    storageBucket: 'YOUR_PROJECT_ID.firebasestorage.app',
    messagingSenderId: 'YOUR_MESSAGING_SENDER_ID',
    appId: 'YOUR_FIREBASE_APP_ID',
  };

  const STORAGE_KEY = 'nineball_firebase_config_v1';

  NineBall.getFirebaseConfig = function () {
    // Allow optional localStorage override for quick testing before pushing config to GitHub
    try {
      const saved = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.apiKey && parsed.projectId && !String(parsed.apiKey).startsWith('YOUR_')) {
          return parsed;
        }
      }
    } catch (_) {}
    return DEFAULT_FIREBASE_CONFIG;
  };

  NineBall.isFirebaseConfigured = function (cfg) {
    const c = cfg || NineBall.getFirebaseConfig();
    return Boolean(
      c &&
        c.apiKey &&
        c.authDomain &&
        c.projectId &&
        !String(c.apiKey).startsWith('YOUR_') &&
        !String(c.projectId).startsWith('YOUR_')
    );
  };

  NineBall.saveCustomFirebaseConfig = function (cfgObj) {
    if (!global.localStorage) return false;
    global.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfgObj));
    return true;
  };

  NineBall.clearCustomFirebaseConfig = function () {
    if (!global.localStorage) return;
    global.localStorage.removeItem(STORAGE_KEY);
  };
})(window);
