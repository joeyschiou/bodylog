# 交接：身形紀錄 bodylog（給 Jaden-PC 上的 Claude Code）

這包是 Jaden 在 claude.ai 雲端對話裡做好、已測過的 iPhone 主畫面網頁 App。你的工作是把它放上 GitHub Pages。Jaden 已明確同意這個 repo 用 **public**（GitHub Pages 在免費方案只支援 public repo；repo 裡只有程式碼，沒有任何照片或個人資料）。這點優先於 `C:\Projects\CLAUDE.md` 的「預設 private」規則。

## 要做的事

用 PowerShell，依序執行。每一步都確認輸出正常再往下。

1. 解壓到工作區（zip 預期在「下載」；不在就問 Jaden 放在哪）：
   ```powershell
   $zip = "$env:USERPROFILE\Downloads\bodylog-handoff.zip"
   Expand-Archive $zip -DestinationPath C:\Projects -Force
   Set-Location C:\Projects\bodylog
   git status
   git log --oneline
   ```
   預期：`git status` 乾淨，`git log` 有 3 個 commit，分支是 `main`。

2. 建 public repo 並推上去：
   ```powershell
   gh repo create joeyschiou/bodylog --public --description "Body log PWA" --source . --remote origin --push
   ```
   如果 `joeyschiou/bodylog` 已經存在：先 `gh repo view joeyschiou/bodylog`，是空 repo 就 `git remote add origin https://github.com/joeyschiou/bodylog.git` 再 `git push -u origin main`；不是空的就停下來問 Jaden，**不要 force push**。

3. 打開 GitHub Pages（main 分支、根目錄）：
   ```powershell
   gh api -X POST repos/joeyschiou/bodylog/pages -f "source[branch]=main" -f "source[path]=/"
   ```
   如果回 409（已經開了）就跳過。

4. 等部署完成並驗證：
   ```powershell
   for ($i = 0; $i -lt 30; $i++) {
     $s = gh api repos/joeyschiou/bodylog/pages/builds/latest --jq .status 2>$null
     Write-Host "build: $s"
     if ($s -eq 'built') { break }
     Start-Sleep 10
   }
   (Invoke-WebRequest https://joeyschiou.github.io/bodylog/ -UseBasicParsing).StatusCode
   (Invoke-WebRequest https://joeyschiou.github.io/bodylog/lib/mp4-muxer.js -UseBasicParsing).StatusCode
   ```
   成功訊號：最後兩行都是 `200`。

5. 回報給 Jaden（繁體中文、簡短）：網址 `https://joeyschiou.github.io/bodylog/`，以及下面「iPhone 安裝」三步。

## iPhone 安裝（轉告 Jaden）

1. 用 **Safari** 打開 `https://joeyschiou.github.io/bodylog/`。
2. 分享 → 加入主畫面。
3. 之後只從主畫面的「身形紀錄」開啟。主畫面 App 的資料和 Safari 分開存，在 Safari 分頁裡拍的照片不會出現在主畫面 App。

## 這個專案是什麼

- 純靜態 PWA，沒有後端。照片存在 iPhone 上這個 App 的 IndexedDB，不進「照片」圖庫、不上傳。
- 「拍照」用 `<input type=file capture>` 叫 iOS 相機，iOS 不會把這樣拍的照片存進圖庫。
- 「做影片」：每張秒數、3:4 / 9:16 / 1:1、完整顯示或填滿、日期浮水印、日期範圍。主路徑 WebCodecs H.264 + mp4-muxer（30fps），沒有 WebCodecs 時退回 MediaRecorder。
- 「設定與備份」：匯出 / 還原 .zip（照片 + manifest.json）。
- 右上角「飲食」連到 Jaden 的 Claude 頁面「飲食與體重」：https://claude.ai/artifact/8Uajxexao896WTjUGp6pmo （AI 分析餐點、每日收支、體重趨勢；資料存在那個頁面自己的雲端儲存，不在這個 repo）。

## 檔案

| 路徑 | 內容 |
|---|---|
| `index.html` | 介面與樣式 |
| `app.js` | 全部邏輯（IndexedDB、影像處理、EXIF 日期、影片輸出、備份） |
| `sw.js` | 離線快取（network first）。**每次改程式都要把 `CACHE` 版本號加一**，不然手機會一直用舊版 |
| `manifest.webmanifest`、`icons/` | 主畫面圖示與 PWA 設定 |
| `lib/mp4-muxer.js` | mp4-muxer 5.2.2（npm 官方 build，未修改） |
| `lib/fflate.js` | fflate 0.8.3 UMD（npm 官方 build，未修改） |

## 已測過（雲端 headless Chrome，iPhone 尺寸）

匯入（含 EXIF 拍攝日期、EXIF 旋轉）、拍照、檢視、改日期、刪除、產生影片（ffprobe 確認 H.264 1080×1440、30fps、長度正確，WebCodecs 與 MediaRecorder 兩條路都通）、備份 zip、還原到全新環境。**還沒在實體 iPhone 上測**，Jaden 第一次用時如果有問題，請他描述或截圖。

## 之後改版的流程

在 `C:\Projects\bodylog` 改 → `sw.js` 的 `CACHE` 加一 → commit → `git push`。GitHub Pages 約一分鐘後更新；iPhone 上關掉 App 再開一次就會拿到新版。
