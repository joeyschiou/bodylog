# 身形紀錄 (bodylog)

iPhone 主畫面網頁 App。拍照或匯入照片後只存在 App 自己的儲存空間（IndexedDB），不會寫進「照片」圖庫，也不會上傳。可把照片依日期串成 MP4。

- 拍照：iOS 相機拍完直接存進 App
- 匯入：從圖庫選多張，會讀 EXIF 拍攝日期
- 做影片：每張秒數、3:4 / 9:16 / 1:1、完整顯示或填滿、日期浮水印、日期範圍；H.264 MP4（WebCodecs，舊系統退回 MediaRecorder）
- 備份 / 還原：.zip（照片 + manifest.json）

部署：任何 HTTPS 靜態主機即可（GitHub Pages：Settings → Pages → Deploy from branch → main / root）。
更新程式後請把 `sw.js` 裡的 `CACHE` 版本號加一。
