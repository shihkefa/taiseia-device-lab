# 三菱重工 MHI CNS SPI 實驗台

TaiSEIA Lab v1.6.0  ·  ESP32-C3 SuperMini 橋接韌體 v1.0.0  ·  2026-12-30

[進入三菱重工 SPI 分頁](https://shihkefa.github.io/taiseia-device-lab/dist/index.html#mhi)　[接線圖 PDF](../dist/mhi/MHI-C3-D17.pdf)　[合併 BIN](../dist/mhi/MHI-C3-v1.0.0-merged.bin)　[ESP-IDF 原始碼](../bridge/esp32c3/)

## 用途與硬體

瀏覽器負責編輯模擬室內機及查看封包。C3 透過原生 USB Serial/JTAG 連電腦，在本地產生 SPI 時脈與室內機狀態，接收 D17／C6 的回覆並套用控制命令。適用於桌上雙板測試。**切勿把這個 C3 主端接到真實空調的 CNS 埠。** 真機和 C3 都可能驅動時脈及資料線。三菱電機 CN105 請用原有的 UART 工作台。

1. 使用一片 ESP32-C3 SuperMini，4 MB Flash，Type-C 直接接晶片的 USB Serial/JTAG。僅有 CH340／CP210x 接 UART0 的板子無法以本版 USB 協議操作。C6 保留原有支援 MHI 的韌體。雙板測試前請拔除整組家電線束。
2. 將 C3 單獨接電腦，用 ESPHome Web 的手動安裝功能或 esptool 選取合併檔 `MHI-C3-v1.0.0-merged.bin`，從 **0x0** 寫入 C3，會覆蓋原有程式。若無法進入下載模式，可按住 BOOT，按放 RESET，最後放開 BOOT。燒錄後正常重啟，並釋放燒錄工具的序列埠。請勿寫到 D17 或 C6。
3. **兩板斷電後接線**。C3 和 C6 各用自己的 USB 線供電，只接下表四條線。D17 元件面朝上、端子進線口朝下時，表格順序對應左至右。這版韌體自訂 GPIO5 為 MOSI、GPIO6 為 MISO，請按 GPIO 編號接線。
4. D17 的 VIN 留空，兩板之間不接 5 V、3V3 或 CS。D17 無自動電源切換或防回灌電路。裝有降壓板 U1 時，須確認 U1 允許輸入懸空時由輸出端外加 3.3 V，且 C6 穩壓器能負擔整板。無法確認時請先用裸 C6 對應 GPIO 測試。

| C3 SuperMini | 訊號方向 | D17 端子 | C6 |
|---|---|---|---|
| GPIO4 | SCK → | J1.5 AUX | GPIO18 |
| GPIO5 | MOSI → | J1.4 RX | GPIO19 |
| GPIO6 | MISO ← | J1.3 TX | GPIO20 |
| GND | 共地 | J1.2 GND | GND |
| 留空 | 無 | J1.1 VIN | 不接 |

## 操作與驗收

- 用電腦版 Chrome 或 Edge 開啟上方分頁。本機版可在專案根目錄執行 `node server.mjs` 或 `start-simulator.cmd`，再開啟 http://127.0.0.1:4173/#mhi 。若仍使用其他品牌的工作台，請先中斷其串口。
- 先按「連接 C3」，選 C3 的 USB 埠。畫面顯示韌體版本僅表示橋接器已回覆。選「自動協商」，按「開始模擬」，讓視窗保持在前景。C6 首次辨識 MHI 後可能重啟，請持續讓 C3 工作。只有連續三個同長度、序號連續、校驗與欄位都正確的穩定控制器回覆才顯示「C6 握手成功」。
- 先在網頁改成暖氣 23.5 °C、回風 25 °C，再到 C6 控制頁讀回。接著在 C6 改模式、風速或擺風，核對網頁的 RX、命令紀錄及下一輪 TX。網頁可設定 16–30 °C，每格 0.5 °C。回風 −15 至 48 °C，每格 0.25 °C。C6 的上層控制整合可能另有限制。C6 將強力和高速都映射到高速。
- 自動模式先送 20 bytes，收到有效 AA 要求後，下一輪送 33 bytes。固定短封包只提供上下擺風，控制器可能先連續嘗試 AA 再改回 A9。左右擺風只在 33 bytes 有效。切換長度後請等待重新確認。
- 「離線示範」可以不插板測試控制項及校驗。待機回覆由網頁產生，永遠不計入實體握手。使用「停止模擬」停止時脈，按「中斷連線」釋放串口後再切回其他協議。
- 如果一直收到 FF 或 00，檢查 GPIO6 ← TX、共地、C6 電源與 MHI 支援。C6 已記住另一設備時可能顯示 `profile_mismatch`，請先查看控制器裝置設定，再決定是否重新辨識。橋接器不會清除控制器設定。若網頁休眠、切到背景或 USB 連線不穩而停止，請回前景並重新連接。

## 時序與通訊

本版針對 Alefa D17 v0.7.13 的 `mhi_bus.cpp` 以及 `mhi_protocol.h`。SPI2 全雙工、模式 3、LSB first，SCK 約 39.06 kHz（40 MHz 晶振除以 16 再除以 64），每約 100 ms 連續送出 160 或 264 個時脈，無 CS。幀間靜默配合 C6 的 1 ms 邊界判斷。不同機型可能有其他間隔與欄位。這裡只模擬指定的控制器子集，沒有驗證所有壁掛、吊隱機種或其他 MHI 介面。

USB 使用 115200 8N1 設定和 ASCII 行協議。每行以 LF 結束。狀態為 8 bytes 大寫 HEX，依序為電源、模式、風速、目標溫度乘 2、回風溫度乘 4 加 61、上下擺風、左右擺風、長度策略。模式 0–4 分別為自動、除濕、冷氣、送風、暖氣。風速 0、1、2、6、7 分別為低、中、高、強力、自動。長度策略用十進位 0、20、33 對應自動、短、長。

| 送給 C3 | 行為 |
|---|---|
| `MHI1 HELLO` | 停止輸出，回報 `MHI1 ID C3 1.0.0` |
| `MHI1 GO 01020730A5000000` | 開始模擬冷氣 24 °C、回風 26 °C、自動風速、自動長度 |
| `MHI1 SET 080102072CA5000000` | 第一個 byte 是欄位遮罩，只改目標溫度為 22 °C |
| `MHI1 PING` | 維持連線，回報 RUN 或 IDLE |
| `MHI1 STOP` | 停止時脈，將三個 SPI 腳位切回輸入 |

C3 每輪回報 `MHI1 F 序號 套用命令後的狀態 MOSI MISO`。網頁檢查序號、簽章、短封包總和及長封包末位校驗，再更新顯示。只有通過檢查的 MISO 設定會套用。C3 上電預設停止，啟動後約三秒未收到有效的心跳或設定便停止。無需 Wi-Fi、雲端、API 金鑰或配對碼。

## 重新編譯與驗證

在 ESP-IDF 5.5.6 已啟用的環境執行。最後一行用本版 esptool 4.x 的指令格式，輸出為完整映像。

```sh
cd bridge/esp32c3
idf.py set-target esp32c3
idf.py build
cd build
python -m esptool --chip esp32c3 merge_bin -o MHI-C3-v1.0.0-merged.bin --flash_mode dio --flash_freq 40m --flash_size 4MB 0x0 bootloader/bootloader.bin 0x8000 partition_table/partition-table.bin 0x10000 mhi_c3.bin
```

發行檔 SHA-256 為 `efdef5f1cea0828c7aa77eb7f78a647e68efea09a5a33bcbe29366d9c3892505`。從網頁專案根目錄執行 `node --test tests/*.test.mjs`。測試向量位於 `tests/mhi-vectors.json`，涵蓋 12 組狀態及 50 組控制器回覆。另以 C6 v0.7.13 的原始處理程式執行軟體雙向測試，包含 24 種情境。尚未以實體兩板量測 USB、SPI 波形或 C6 重啟後的實際行為。

參考 [MHI CNS SPI 資料格式](https://github.com/absalom-muc/MHI-AC-Trace/blob/main/SPI.md)、[MHI-AC-Ctrl](https://github.com/absalom-muc/MHI-AC-Ctrl)、[ESP-IDF C3 SPI 主端](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/api-reference/peripherals/spi_master.html) 及 [C3 原生 USB](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/api-guides/usb-serial-jtag-console.html)。
