# 美的空調 UART 模擬

本頁描述室內機與 Wi-Fi 模組之間的 9600 8N1 通訊。網頁扮演室內機，收到控制器命令才回覆。模擬範圍不含紅外線、線控器、雲端或 Wi-Fi 登入。公開封包重播已經過軟體測試，尚未在你的空調或 D17 上驗證。

## 操作

1. 工作台選「美的空調」，到「協定設定」指定請求 SYNC。自動會接受兩種格式。一般模式只接受 LEN XOR AC，PortaSplit 只接受 00。室內機回覆使用 00，因此看到 00 回覆無法辨認機型。
2. 先跑離線測試。預設會查詢兩批能力、連續查詢兩次狀態，再寫入冷房 24.5 °C、中風、上下擺風並讀回。若關閉 B5 回覆，測試會直接查詢狀態。
3. 點選工作台上的電源、模式、風速、溫度或擺風，控制器下次讀取可看到變更。切到 PortaSplit 時只保留上下擺風，原先的左右擺風會停止，雙軸擺風會改成上下。
4. 累計能耗預設停用。若要測試 C1 第 4 組，可選 BCD 後再填入模擬值。控制器若沒有查詢該組，不會自動收到能耗。

## 封包與限制

[Frame.cpp](https://github.com/dudanov/MideaUART/blob/eeea6c3e9b4474f067054592b435be1c4e466815/src/Frame/Frame.cpp) 與 [FrameData.cpp](https://github.com/dudanov/MideaUART/blob/eeea6c3e9b4474f067054592b435be1c4e466815/src/Frame/FrameData.cpp) 定義外框及資料校驗。框架以 AA 開始，LEN 是總長減一，設備類型是 AC。位置從 0 起算，第 8 位元組是協議版本，第 9 位元組是框架類型，第 10 位元組開始是資料區。CRC-8/MAXIM 覆蓋資料區，不含最後兩個校驗位元組。LEN 到末端相加取低八位應為 00。模擬器要求兩項校驗都正確，不接受另一種只有加總校驗的變體。

| 收到的資料區開頭 | 框架類型 | 模擬回覆 |
| --- | --- | --- |
| B5 01 11 或 B5 01 00 | 03 | B5 第一批能力，包含模式、擺風及溫度 |
| B5 01 01 00 或 B5 01 01 01 | 03 | B5 第二批能力，含節能、防凍、強力及能耗支援 |
| 41 81 | 03 | C0 一般狀態 |
| 41 21 00 FF | 03 | C0 狀態，支援 PortaSplit 24 位元組短查詢 |
| 40 | 02 | C0 套用後狀態 |
| 41 21 01 44 | 03 | C1 第 4 組，需要先啟用 BCD 模擬 |

- [MideaUART 能力解析](https://github.com/dudanov/MideaUART/blob/eeea6c3e9b4474f067054592b435be1c4e466815/src/Appliance/AirConditioner/Capabilities.cpp) 使用小端序能力編號、長度和值。此處兩批能力是模擬設定，機型可能回單批或完全不回覆。B5 沒有回覆不會阻擋 41 查詢。
- [狀態定義](https://github.com/dudanov/MideaUART/blob/eeea6c3e9b4474f067054592b435be1c4e466815/include/Appliance/AirConditioner/StatusData.h) 和 [數值換算](https://github.com/dudanov/MideaUART/blob/eeea6c3e9b4474f067054592b435be1c4e466815/src/Appliance/AirConditioner/StatusData.cpp) 提供模式、風速與擺風欄位。模擬範圍是 16–30 °C、每段 0.5 °C。室內外感測器使用半度編碼。節能寫入與回報分別使用資料區第 9 位元組的 0x80 與 0x10。提示音只解讀當次命令，沒有獨立蜂鳴器開關。
- [ESPHome PortaSplit](https://github.com/esphome/esphome/blob/dev/esphome/components/midea_portasplit/midea_portasplit.cpp) 的短查詢、風向與防凍位置和一般模式有差異。本工具只模擬空調命令與狀態，無主動 63 保活、0D 網路狀態、05 遙測、未映射屬性、定時或華氏切換。未映射位元不會產生對應實體。
- [msmart 第 4 組解析](https://github.com/mill1000/midea-msmart/blob/main/msmart/device/AC/command.py#L1265-L1331) 的累計能耗使用資料區第 4–7 位元組。BCD 模擬將八位十進位數除以 100，範圍是 0–999999.99 kWh，例如 12 34 56 78 表示 123456.78 kWh。部分機型採二進位編碼，即使四個位元組都符合 BCD 也不能直接判定。轉譯會標明假設，無效 BCD 不換算。沒有模擬即時功率。

## 重播測試

執行 `node --test tests/midea.test.mjs`。下列公開記錄用於獨立比對，測試中的跨機型查詢和回覆分別列出來源。

| 公開紀錄 | 用途 |
| --- | --- |
| [MideaUART #8](https://github.com/dudanov/MideaUART/issues/8) | B5 請求、單批能力回覆 |
| [ESPHome #3880](https://github.com/esphome/issues/issues/3880) | 一般查詢與 C0 狀態，回覆末端帶請求 CRC |
| [ESPHome #18901](https://github.com/esphome/esphome/issues/18901) | 40 控制及 C0 回讀 |
| [ESPHome #19316](https://github.com/esphome/esphome/issues/19316) | 送風模式開關及上下擺風 |
| [MideaUART #34](https://github.com/dudanov/MideaUART/issues/34) | 第 4 組能耗查詢 |
| [ESPHome #6232](https://github.com/esphome/issues/issues/6232) | C1 回覆，以 BCD 假設模擬 0.35 kWh |

模擬器沿用請求框架類型及版本，C0 末端預設帶請求的最後一個資料位元組，協議版本 03 的狀態讀取則帶請求 CRC。這是對照公開記錄的選擇。PortaSplit 測試向量依 ESPHome 程式生成，未取得同機型的實機擷取。
