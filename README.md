# Bi-a 9 Bóng Pro (9-Ball Pool Web Game)

Ứng dụng web game **Bi-a 9 Bóng (9-Ball Pool)** tối ưu cho màn hình điện thoại (Android & iOS), sử dụng **HTML5 Canvas**, **Tailwind CSS**, **Box2D (Planck.js)**, **Firebase (Google Auth + Cloud Firestore)** và **PeerJS (WebRTC)**.

---

## Tính năng chính
- **Vật lý 2D Box2D (60fps, 240Hz sub-steps) & Áp-phê bi cái 3D:**
  - Cule (Follow), Trô (Draw), Áp-phê Trái/Phải đổi góc bật băng, xoáy cong nhẹ (Swerve) & Spin Throw.
  - Bảng chọn điểm chọc bi cái trực quan (kéo tự do + 5 nút chọn nhanh) kèm đường cong dự đoán quỹ đạo theo xoáy.
- **Luật chơi Bi-a 9 Bóng chuẩn WPA:**
  - Xếp bi hình thoi (bi 1 ở đỉnh trên, bi 9 sọc vàng ở chính giữa), chạm bi nhỏ nhất đầu tiên, Ball-in-Hand khi phạm lỗi, đặt lại bi 9 nếu phạm lỗi, thắng Golden Break / Combo và xử thua 3 lỗi liên tiếp.
- **3 chế độ chơi linh hoạt:**
  1. **Online 3G / 4G / 5G (Firebase + Đăng nhập Google):** Hoạt động ổn định qua mạng di động (không bị chặn CGNAT như P2P), hiển thị tên & avatar Google, sảnh phòng công khai live, mã phòng 5 ký tự + QR và lưu lịch sử Thắng/Thua.
  2. **Wi-Fi trực tiếp (PeerJS WebRTC):** Tạo phòng / vào mã không cần đăng nhập khi 2 máy cùng Wi-Fi.
  3. **2 người trên 1 máy (Pass & Play):** Chơi trực tiếp để test nhanh vật lý và luật.

---

## Hướng dẫn cấu hình Firebase (Chơi Online 3G/4G + Đăng nhập Google)

Tất cả chạy hoàn toàn **miễn phí** trên gói **Firebase Spark Plan**:

1. **Tạo dự án Firebase:**
   - Truy cập [https://console.firebase.google.com](https://console.firebase.google.com) → bấm **Create a project**.
2. **Bật đăng nhập Google (Authentication):**
   - Vào **Build → Authentication → Get started → Sign-in method**.
   - Chọn **Google** → bật **Enable** → chọn Support email → bấm **Save**.
   - Vào tab **Settings → Authorized domains** → bấm **Add domain** và thêm domain GitHub Pages của bạn:
     `ten-tai-khoan.github.io` *(lưu ý: KHÔNG ghi `https://` và KHÔNG ghi dấu `/`)*.
3. **Bật Cloud Firestore & cài đặt luật bảo mật:**
   - Vào **Build → Firestore Database → Create database** → chọn vị trí gần Việt Nam (ví dụ `asia-southeast1` Singapore) → chọn **Start in production mode**.
   - Chuyển sang tab **Rules**, copy toàn bộ nội dung file `firestore.rules` trong thư mục dự án dán vào và bấm **Publish**.
4. **Lấy `firebaseConfig` dán vào code:**
   - Vào **Project Settings (⚙️) → General → Your apps → Add app → Web (`</>`)**.
   - Copy khối `firebaseConfig` (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) và thay thế vào `DEFAULT_FIREBASE_CONFIG` trong file `js/firebase-config.js`.
   *(Bạn cũng có thể bấm nút ⚙️ ngay trong Sảnh game để dán nhanh `firebaseConfig` và test thử ngay trên trình duyệt!)*

---

## Hướng dẫn đưa code lên GitHub và chạy qua GitHub Pages

Dự án đã có sẵn file workflow tự động deploy tại `.github/workflows/pages.yml` và `.nojekyll`.

### Cách 1: Đẩy bằng Git CLI (khuyên dùng)
1. Tạo 1 repository mới trên GitHub (ví dụ: `nine-ball-pool`, chọn **Public**).
2. Mở terminal trong thư mục dự án và chạy:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: 9-Ball Pool Pro with Box2D & Firebase Online"
   git branch -M main
   git remote add origin https://github.com/<TEN-TAI-KHOAN>/nine-ball-pool.git
   git push -u origin main
   ```
3. Trên GitHub repo → vào **Settings → Pages** → mục **Build and deployment → Source** chọn **GitHub Actions** (hoặc **Deploy from a branch → main / root**).
4. Đợi ~30–60 giây, game sẽ chạy tại:
   `https://<TEN-TAI-KHOAN>.github.io/nine-ball-pool/`

### Cách 2: Upload trực tiếp trên web GitHub (không cần cài Git)
1. Tạo repository Public mới trên GitHub.
2. Bấm **Add file → Upload files**, kéo thả toàn bộ file & thư mục (`index.html`, `js/`, `firestore.rules`, `firebase.json`, `.nojekyll`, `.github/`) vào rồi bấm **Commit changes**.
3. Vào **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)` → Save**.
4. Nhớ thêm `<TEN-TAI-KHOAN>.github.io` vào **Firebase Authentication → Authorized domains** để đăng nhập Google hoạt động trên điện thoại 3G/4G!
