# VPN alternator v1.1（Node.js 跨平台 GUI 版）

將原有的 macOS（`vpn_split_mac.command`）與 Windows（`vpn_split.bat`）VPN 分流腳本整合為單一 **Node.js 跨平台圖形化介面（GUI）程式**，無需額外安裝第三方套件即可直接啟動，也支援打包成 Electron 獨立桌面應用程式。

## 主要功能

- **跨平台支援**：自動偵測 **macOS** 與 **Windows**，並將兩個系統的 VPN 連線參數分開儲存在 `config.json`（適合透過 Synology Drive 跨電腦同步）。
- **IP / 網段 / 網址分流管理**：
  - 支援單一 IP（`192.168.1.10`）、CIDR 網段（`192.168.10.0/24`）、網域（`intranet.example.com`）與完整網址（`https://erp.example.com/login`，自動擷取主機名稱）。
  - 支援單筆啟用/停用、批次匯入與即時 DNS 解析測試。
  - 預設目標清單為空，可在介面中自由新增走 VPN 的 IP、網段或網址。
- **四種模式一鍵操作**：連線並套用分流、重新解析並重建路由、中斷連線並還原路由、網路診斷報告。
- **應用程式圖示**：`assets/` 內含「一條網路線連接兩個建築物跟一朵雲」設計的 `icon.svg`、`icon.png`、`icon.icns`（macOS）、`icon.ico`（Windows）。

## 快速啟動（免安裝相依套件）

需先安裝 **Node.js 18 以上版本**。

- **macOS**：雙擊 `start-mac.command`，或在終端機執行 `npm start`。按下「連線並套用分流」時會自動跳出 macOS 系統管理者授權視窗（支援 Touch ID / 密碼）。
- **Windows**：雙擊 `start-windows.bat`（會自動以系統管理員身分提權並開啟桌面視窗），或在系統管理員終端機執行 `npm start`。

## 指令列模式（選用）

```bash
npm run connect      # 連線並套用分流
npm run refresh      # 重新解析網域並重建路由
npm run disconnect   # 移除分流路由並中斷 VPN
npm run diag         # 輸出網路診斷資訊
```

## 已建置好的可安裝程式（`dist/`）

專案的 `dist/` 資料夾已預先建置好免安裝 Node.js 即可執行的獨立安裝包：

- **macOS（Apple Silicon）**：雙擊 `dist/VPN-alternator-1.1-mac-arm64.pkg`，依系統安裝精靈安裝至「應用程式（`/Applications/VPN alternator.app`）」。
- **Windows（64 位元）**：解壓 `dist/VPN-alternator-1.1-win-x64-Installer.zip`，雙擊 `Install-VPN-alternator.bat` 即可安裝並建立桌面與開始功能表捷徑（移除時執行 `Uninstall-VPN-alternator.bat`）。
- 打包安裝後的設定檔會儲存在作業系統的使用者資料目錄（macOS：`~/Library/Application Support/VPN alternator/config.json`；Windows：`%APPDATA%\VPN alternator\config.json`），不會受限於唯讀安裝目錄。

## 自行重新打包安裝程式（選用）

```bash
npm install
npm run start:desktop   # 以 Electron 視窗直接開啟
npm run build:mac       # 打包 macOS 版本（套用 assets/icon.icns）
npm run build:win       # 打包 Windows NSIS .exe 安裝檔（套用 assets/icon.ico）
```
