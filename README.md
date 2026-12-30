# 更表 · Shift Calendar

一個為你重新設計嘅更表 App：**即時同步、單字母快捷輸入、只有你可以改，其他人只可以睇**。

## 功能

| 功能 | 說明 |
| --- | --- |
| ⚡ 單鍵輸入 | 管理員撳一下日期，再按 **A／B／C／E／L／O／G** 即時儲存，毋須再按儲存 |
| 🗓 四種更份 | A 早更 `07:30–17:06`、B 下午更 `15:30–翌日 01:06`、C 夜更 `22:30–翌日 08:06`、E 日更 `08:30–18:06` |
| 🏖 三種假期 | **L** 放假、**OD** 休息日、**GH** 公眾假期（按 `L`／`O`／`G`） |
| 👀 即時同步 | 你一發布，其他人部機即刻見到，唔使 refresh |
| 🔒 權限分明 | 全世界有連結就睇到；只有你嘅 Google 管理員帳戶可以改（Firestore 安全規則把關） |
| 📊 今日＋下一個更 | 首頁顯示今日係咩更、幾點至幾點，同埋下一個更幾時 |
| 📈 每月統計 | 工作日、A／B／C／E 更數、放假數一目了然 |
| 🌙 深淺色 | 跟系統，亦可手動切換 |
| 📴 離線 | 加到主畫面後，離線都睇到上次嘅更表；上返網自動同步 |
| 📝 備註 | 每日可加短備註，日曆上有小圓點提示 |

## 儲存喺邊？

用 **Google Firebase Firestore**（同 Google Drive 一樣係 Google 服務）：

> **全新開始**：呢個 App 用獨立嘅新資料位置 `rosters/calendar-{年份}`（例如 `rosters/calendar-2026`），完全唔會讀取舊版「私人更表」嘅資料；舊有 Firebase 規則已經覆蓋，唔使改規則。

- ✅ **即時推送**：Firestore `onSnapshot`，你改完其他人 1 秒內見到，冇 polling 延遲
- ✅ **免費額度足夠**：Spark 方案每日 50,000 次讀取、20,000 次寫入，一個人用幾乎用唔到
- ✅ **權限安全**：Firestore Security Rules 寫明 `allow read: if true;`、`allow write: if request.auth.uid == "<管理員 UID>"`；即係其他人就算改網頁源碼都寫唔到
- ❌ Google Drive／Sheets 唔適合：冇即時推送，要隔幾秒至幾分鐘 re-read，仲要處理 OAuth

> 資料實際存放地區係開 Firebase project 時揀嘅；最接近香港係 `asia-east2`（香港）。如果你要搬去香港 region 嘅新 Firebase project，可以照 README 下面「搬去香港 region」做。

## 安裝到 Windows 11

呢個 App 係 PWA，可以直接安裝成 Windows 11 桌面應用程式（獨立視窗、開始功能表圖示、可釘選到工作列），唔使另外下載 exe：

1. 用 **Microsoft Edge**（或 Chrome）開 https://d-hkd.github.io/shift-calendar/
2. 撳瀏覽器右上角「…」選單
3. Edge：揀「應用程式」→「將此網站安裝為應用程式」；Chrome：揀「儲存並分享」→「安裝更表」
4. 或者按 App 右下角「安裝到 Windows 11」，如見到「安裝」掣可以直接一鍵安裝
5. 安裝後可喺開始功能表搵到「更表」，亦可釘選到工作列
## 快速輸入

管理員登入後，日曆上點任何一日：

```
A = A 更（早更）
B = B 更（下午更）
C = C 更（夜更）
E = E 日更
L = 放假
O = OD 休息日
G = GH 公眾假期
Esc = 關閉
```

撳日期後直接打字母就即刻儲存，唔使再撳「儲存」。備註可以在輸入框打完，再撳更份或按鍵盤一次過儲存。

## 權限

- **你**：用 Google 登入（UID 已寫在 `firebase-config.js` 嘅 `ADMIN_UID`）→ 可以改更表
- **其他人**：打開連結即可看，唔使登入，亦改唔到

## 部署

呢個資料夾係純靜態網站，推上 GitHub 然後開 GitHub Pages 即可：

1. 建立新 repo（例如 `shift-calendar`）
2. 上載全部檔案到 `main`
3. Repo → Settings → Pages → Deploy from a branch → `main` / `(root)`
4. 網址：`https://<你嘅帳號>.github.io/shift-calendar/`

## 本機測試

```bash
python -m http.server 8080
# 開 http://localhost:8080
```

## 檔案

```
index.html            介面
styles.css            設計（深／淺色）
app.js                日曆、快捷輸入、Firebase 同步、管理員登入
firebase-config.js    Firebase 設定 + 管理員 UID
manifest.json         PWA manifest
sw.js                 Service Worker（離線）
icons/                App 圖示
```

## 搬去香港 region 嘅 Firebase project（可選）

現有 project `daniel-shift` 嘅 Firestore 地區係建立時定咗，改唔到。想資料物理上放喺香港：

1. Firebase Console → 新增 project → 建立 Firestore，位置揀 **asia-east2 (Hong Kong)**
2. 開 Google Sign-in（Authentication → Sign-in method → Google）
3. 加 `你的帳戶.github.io` 到 Authentication → Settings → Authorized domains
4. 用新 project 嘅 web config 換掉 `firebase-config.js`
5. 用 Google 登入一次，拎你嘅 UID，填入 `firebase-config.js` 嘅 `ADMIN_UID` 同 Firestore Rules
6. 新 project 嘅 Firestore Rules：

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /rosters/{year} {
      allow read: if true;
      allow create, update, delete: if request.auth != null
        && request.auth.uid == "你嘅 UID";
    }
  }
}
```

## License

MIT
