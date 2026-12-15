# Bambu Lab Printer Status Bar (`bambu-printer-statusbar`)

Extension thanh trạng thái dưới cùng (**Status Bar**) cho **Antigravity IDE** và **VS Code**, hiển thị trạng thái máy in 3D **Bambu Lab** theo thời gian thực qua **mạng LAN** và **Bambu Cloud** — **độc lập hoàn toàn, không phụ thuộc MCP, không thư viện ngoài, 0 token AI**.

---

## Tính năng

- **Hiển thị gọn trên Status Bar dưới cùng:**
  - Đang in: `A1 30% · L9/193 · 34p · 240°/85°`
  - Tự đổi biểu tượng và trạng thái: Đang in / Đang chuẩn bị / Tạm dừng / Hoàn tất / Rảnh / Offline.
  - Tự đổi màu nền cảnh báo: nền vàng khi tạm dừng hoặc có cảnh báo HMS, nền đỏ khi lỗi in.
- **Rê chuột lên (Tooltip chi tiết):** Tên máy in, tên file đang in, thanh tiến độ, layer hiện tại/tổng layer, giờ dự kiến hoàn tất, giai đoạn, tốc độ, nhiệt độ đầu phun & bàn in, sợi nhựa (cuộn ngoài / AMS), tín hiệu Wi-Fi & Firmware.
- **Click vào thanh trạng thái:** Mở menu nhanh để làm mới (`pushall`), quét lại IP LAN (SSDP) hoặc mở phần cài đặt.
- **Thông báo khi in xong / tạm dừng / lỗi** *(có thể tắt trong Settings)*.
- **Hỗ trợ cả LAN & Bambu Cloud (xem từ mọi nơi ngoài LAN):**
  - Chế độ **`auto` (mặc định):** Ưu tiên kết nối LAN trực tiếp khi ở nhà (siêu nhanh); khi mang máy ra ngoài không thấy LAN sẽ **tự động chuyển sang Bambu Cloud MQTT** (`us.mqtt.bambulab.com:8883` / `cn.mqtt.bambulab.com:8883`), và tự quay về LAN khi về nhà.
  - Có thể chuyển nhanh giữa **`Auto (LAN → Cloud)`**, **`Chỉ LAN`** và **`Chỉ Bambu Cloud`** ngay từ menu click trên thanh trạng thái.
  - Token Bambu Cloud được lưu mã hoá trong **`SecretStorage`** của hệ điều hành (không lưu dạng plain-text trong `settings.json`).
- **Setup Wizard cài đặt lần đầu (`bambuStatus.setupWizard`):**
  - Tự động gợi ý mở Wizard khi cài lần đầu mà chưa có cấu hình (hoặc chạy bất cứ lúc nào từ `Ctrl+Shift+P` → **`Bambu Printer: Setup Wizard (Cài đặt lần đầu)`** / click trên thanh trạng thái).
  - Hỗ trợ chọn chế độ kết nối (`Auto` / `LAN` / `Cloud`), đăng nhập Bambu Cloud (Email + Mật khẩu + mã xác thực Email/2FA hoặc dán trực tiếp Access Token), tự quét máy in trong mạng LAN qua SSDP và kiểm tra kết nối TLS MQTT trực tiếp.
- **Tự động kết nối & không lưu mật khẩu trong mã nguồn:**
  - Tự đọc `PRINTER_HOST`, `BAMBU_SERIAL`, `BAMBU_TOKEN`, `BAMBU_MODEL` từ `~/.gemini/config/mcp_config.json` (nếu có).
  - Dự phòng tự đọc `access_code` từ `BambuStudio.conf` và tự quét lại IP qua LAN SSDP (`UDP 2021`) khi router đổi IP.
  - Có thể ghi đè trực tiếp trong **Settings → `bambuStatus`**.

---

## Cấu trúc dự án

```text
bambu-statusbar/
├── package.json            # Manifest & khai báo cấu hình extension
├── extension.js            # Giao diện Status Bar, Tooltip, QuickPick, thông báo
├── setupWizard.js          # Setup Wizard 4 bước + luồng đăng nhập Bambu Cloud
├── bambuMqtt.js            # Client TLS MQTT 3.1.1 thuần Node (LAN + Cloud + Auto failover)
├── bambuCloud.js           # Client API Bambu Cloud (đăng nhập, xác thực, danh sách máy in)
├── package-vsix.ps1        # Script đóng gói file .vsix (không cần vsce)
├── install-antigravity.ps1 # Script build & cài nhanh vào Antigravity IDE
└── README.md
```

---

## Cài đặt & Đóng gói

### 1. Cài trực tiếp từ file `.vsix` (Nhanh nhất)

Tải `bambu-printer-statusbar-1.2.0.vsix` tại mục [Releases](https://github.com/Longg249/bambu_MQTT/releases/latest), sau đó chạy lệnh:

**Antigravity IDE (Windows PowerShell):**
```powershell
& "$env:LOCALAPPDATA\Programs\Antigravity IDE\bin\antigravity-ide.cmd" --install-extension bambu-printer-statusbar-1.2.0.vsix --force
```

**VS Code:**
```bash
code --install-extension bambu-printer-statusbar-1.2.0.vsix --force
```

### 2. Tự build & cài từ mã nguồn (Windows PowerShell)

```powershell
git clone https://github.com/Longg249/bambu_MQTT.git
cd bambu_MQTT
.\install-antigravity.ps1
```

> Sau khi cài, bấm **`Ctrl+Shift+P`** → chọn **`Developer: Reload Window`** để thanh trạng thái hiển thị ngay.

---

## Tuỳ chỉnh (`Settings` → tìm `bambuStatus`)

| Tuỳ chọn | Mặc định | Mô tả |
| :--- | :--- | :--- |
| `bambuStatus.connectionMode` | `"auto"` | Chế độ kết nối: `"auto"` (LAN → tự chuyển Cloud), `"lan"` (chỉ LAN), `"cloud"` (chỉ Bambu Cloud) |
| `bambuStatus.cloudRegion` | `"global"` | Khu vực Bambu Cloud: `"global"` (`us.mqtt.bambulab.com`) hoặc `"cn"` (`cn.mqtt.bambulab.com`) |
| `bambuStatus.alignment` | `"right"` | Vị trí trên thanh Status Bar (`"right"` hoặc `"left"`) |
| `bambuStatus.priority` | `999` | Thứ tự ưu tiên trên Status Bar (`999` nằm sát `agy-quota` ở `1000`) |
| `bambuStatus.showLayer` | `true` | Hiện `L<hiện tại>/<tổng>` khi đang in |
| `bambuStatus.showTemps` | `true` | Hiện nhiệt độ đầu phun/bàn in (`240°/85°`) |
| `bambuStatus.notifyOnFinish` | `true` | Hiện thông báo khi bản in hoàn tất, tạm dừng hoặc lỗi |
| `bambuStatus.printerName` | `""` | Nhãn ngắn tuỳ chọn trên Status Bar (để trống sẽ dùng tên model như `A1`) |
| `bambuStatus.host` | `""` | Ghi đè IP LAN máy in (để trống để tự đọc từ `mcp_config.json` / SSDP) |
| `bambuStatus.serial` | `""` | Ghi đè số Serial máy in |
| `bambuStatus.token` | `""` | Ghi đè LAN Access Code |
| `bambuStatus.model` | `""` | Ghi đè mã model (`a1`, `a1mini`, `p1s`, `x1c`, `h2d`, ...) |
