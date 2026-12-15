# Bambu-Vscode

[![Release](https://img.shields.io/github/v/release/Longg249/bambu_MQTT?label=release&color=2ea44f)](https://github.com/Longg249/bambu_MQTT/releases/latest)
[![Platform](https://img.shields.io/badge/IDE-Antigravity%20%7C%20VS%20Code-007acc)](https://github.com/Longg249/bambu_MQTT)
[![Dependencies](https://img.shields.io/badge/dependencies-0%20(pure%20Node.js)-brightgreen)](https://github.com/Longg249/bambu_MQTT)
[![AI Tokens](https://img.shields.io/badge/AI%20tokens-0-blue)](https://github.com/Longg249/bambu_MQTT)
[![Transport](https://img.shields.io/badge/MQTT-LAN%20%2B%20Bambu%20Cloud-orange)](https://github.com/Longg249/bambu_MQTT)

Extension **All-in-One cho in 3D Bambu Lab** ngay trong **Antigravity IDE** và **VS Code**: tích hợp **3D Mesh Viewer** ([Antigravity-3D-Mesh-Viewer](https://github.com/Longg249/Antigravity-3D-Mesh-Viewer)), **Slice & Gửi in 1-click**, và **thanh trạng thái máy in live (LAN + Bambu Cloud)**.

Hoạt động **độc lập hoàn toàn** (không cần MCP, không cần `node_modules`, **0 token AI**) — tự động dùng **LAN trực tiếp** khi ở nhà và chuyển sang **Bambu Cloud** khi ra ngoài.

---

## Xem trước hiển thị

### Trên thanh Status Bar dưới cùng

```text
Đang in (LAN)     :  A1 60% · L63/193 · 19p · 240°/85°
Đang in (Cloud)   :  ☁ A1 60% · L63/193 · 19p · 240°/85°
Đang chuẩn bị     :  ↻ A1 Cân bằng bàn in · 140°/85°
Tạm dừng          :  ⏸ A1 Tạm dừng 60% · 240°/85°       (nền vàng)
Hoàn tất          :  ✓ A1 Xong · 38°/32°
Rảnh              :  A1 Rảnh · 30°/28°
Lỗi / HMS         :  ✕ A1 Lỗi · 240°/85°                (nền đỏ / vàng)
Chưa cấu hình     :  🔧 Bambu: Cài đặt ngay             (click mở Setup Wizard)
```

### Khi rê chuột lên (Tooltip)

```text
Bambu Lab A1 (My Printer) — 🟢 Đang in

File:       sample_part_v2
Tiến độ:    ██████░░░░ 60% · Layer 63 / 193
Còn lại:    19p (xong khoảng 13:36)
Giai đoạn:  Đang in
Tốc độ:     Chuẩn (100%)
Nhiệt độ:   Đầu phun 240.0°C / 240°C · Bàn in 85.1°C / 85°C
Sợi nhựa:   PETG (Cuộn ngoài)
────────────────────────────────────────────────────────────
🏠 LAN trực tiếp (192.168.1.100) · Wi-Fi -49dBm · FW 01.09.00.00 · Live 13:17:02 (0 token)
[Làm mới] · [Chế độ] · [Setup Wizard] · [Cài đặt]
```

---

## Tính năng chính

- **Live Telemetry qua TLS MQTT 3.1.1 thuần Node.js** — không phụ thuộc MCP, không cài `node_modules`, không tốn token AI.
- **Tự động chuyển đổi LAN ↔ Bambu Cloud (`auto`):**
  - Ở nhà: kết nối thẳng tới máy in qua LAN (`cổng 8883`), phản hồi tức thì.
  - Ra ngoài: không thấy LAN sẽ tự chuyển sang **Bambu Cloud MQTT** (`us.mqtt.bambulab.com:8883` / `cn.mqtt.bambulab.com:8883`).
  - Về nhà: tự dò lại LAN và chuyển về kết nối trực tiếp.
- **Setup Wizard 4 bước tích hợp sẵn:**
  - Tự quét máy in đang bật trong mạng LAN qua **SSDP** (`UDP 2021 / 1990`).
  - Tự tải danh sách máy in gắn tài khoản khi đăng nhập **Bambu Cloud**.
  - Tự phát hiện thông số sẵn có từ `BambuStudio.conf` hoặc `~/.gemini/config/mcp_config.json` (nếu có).
  - Kiểm tra kết nối TLS MQTT thực tế trước khi lưu cấu hình.
- **Tích hợp sẵn 3D Mesh Viewer ([Antigravity-3D-Mesh-Viewer](https://github.com/Longg249/Antigravity-3D-Mesh-Viewer)):**
  - Tự động mở xem 3D mượt mà cho **`.stl`**, **`.3mf`**, **`.obj`**, **`.ply`**, **`.glb`**, **`.gltf`** (kể cả khi bấm link file từ khung Chat hoặc Terminal).
  - Đầy đủ công cụ kiểm tra CAD & in 3D: **Solid / Wire / Both / X-Ray**, **Sharp Edges**, **Đo khoảng cách 2 điểm & đường kính Ø 3 điểm**, **Section Cut (cắt mặt cắt)**, **Overhang Alert (35°–60°)**, **Khung bàn in Bambu (256×256 / 180×180)**, **So sánh 2 mô hình**, **Kiểm tra lỗi lưới (Non-manifold / Watertight)**.
  - **Thanh hành động Bambu gắn trực tiếp trên 3D Viewer:** nút **`Slice`**, **`Slice & In` / `Gửi In`**, **`Bambu Studio`** và **huy hiệu trạng thái máy in live** cập nhật theo thời gian thực ngay trong tab xem 3D.
- **Slice & Gửi in ngay trong IDE:**
  - Chuột phải lên bất kỳ file **`.stl`** / **`.3mf`** trong Explorer, trên tab đang mở, hoặc bấm nút **🚀 (`Slice & Gửi in ngay`)** ngay góc trên phải khi xem file 3D.
  - Tự phát hiện **Bambu Studio / OrcaSlicer**, tự flatten chuỗi profile `BBL` (gồm cả profile cá nhân), tự gợi ý nhựa khớp với máy in đang nạp, bật nhanh Auto Tree Support / Infill và hiển thị ngay **thời gian in + số gram nhựa** sau khi slice.
  - Hỗ trợ 3 cách gửi in: **In trực tiếp qua LAN** (Implicit FTPS cổng `990` + MQTT `project_file`, có hộp thoại xác nhận an toàn), **Chỉ upload lên thẻ nhớ SD** (bấm In trên màn hình máy in), hoặc **Mở file đã slice trong Bambu Studio** (dùng được cả với Bambu Cloud / không cần Developer Mode).
  - Hỗ trợ điều khiển nhanh **Pause / Resume / Stop** (có hộp thoại xác nhận an toàn).
- **Thông báo & cảnh báo:**
  - Nền vàng khi tạm dừng hoặc có cảnh báo **HMS**; nền đỏ khi phát sinh lỗi in.
  - Thông báo khi bản in **hoàn tất**, **tạm dừng** hoặc **thất bại**.
- **Hỗ trợ đa dòng máy Bambu Lab:** `A1`, `A1 Mini`, `P1P`, `P1S`, `P2S`, `X1C`, `X1E`, `H2D`, `H2D Pro`, `H2S`, `H2C`, `X2D` (cả cuộn ngoài và **AMS / AMS Lite**).

---

## Cài đặt

### Cách 1: Cài trực tiếp từ file `.vsix` *(Khuyên dùng)*

Tải file `bambu-printer-statusbar-2.0.3.vsix` tại trang [Releases mới nhất](https://github.com/Longg249/bambu_MQTT/releases/latest), sau đó chạy:

**Antigravity IDE (Windows PowerShell):**
```powershell
& "$env:LOCALAPPDATA\Programs\Antigravity IDE\bin\antigravity-ide.cmd" --install-extension bambu-printer-statusbar-2.0.3.vsix --force
```

**VS Code:**
```bash
code --install-extension bambu-printer-statusbar-2.0.3.vsix --force
```

### Cách 2: Tự build & cài từ mã nguồn

```powershell
git clone https://github.com/Longg249/bambu_MQTT.git
cd bambu_MQTT
.\install-antigravity.ps1
```

> Sau khi cài xong, bấm **`Ctrl+Shift+P`** → chọn **`Developer: Reload Window`** để kích hoạt extension ngay lập tức.

---

## Thiết lập lần đầu (Setup Wizard)

Khi mở IDE lần đầu mà chưa có cấu hình, thanh trạng thái sẽ hiện **`Bambu: Cài đặt ngay`** và gợi ý mở **Setup Wizard**. Bạn cũng có thể mở lại bất cứ lúc nào bằng **`Ctrl+Shift+P` → `Bambu Printer: Setup Wizard (Cài đặt lần đầu)`**.

1. **Chọn chế độ kết nối:** `Auto (LAN + Cloud)`, `Chỉ LAN`, hoặc `Chỉ Bambu Cloud`.
2. **Đăng nhập Bambu Cloud** *(nếu chọn Auto hoặc Cloud)*: hỗ trợ Email + Mật khẩu (kèm mã xác thực Email 6 số / 2FA) hoặc dán trực tiếp Cloud Access Token.
3. **Chọn máy in:** tự gộp danh sách máy in tìm được qua **SSDP LAN**, **Bambu Cloud**, `BambuStudio.conf` và `mcp_config.json` (hoặc nhập thủ công).
4. **Kiểm tra kết nối trực tiếp & công cụ gửi in:** test TLS MQTT thực tế, tự kiểm tra **Bambu Studio / OrcaSlicer** và **Bambu Connect** (gợi ý link tải nếu chưa cài), rồi lưu vào User Settings.

---

## Cài thêm Bambu Connect *(Khuyên dùng cho firmware `01.08.05+` & giữ Bambu Handy / Cloud)*

Từ firmware **`01.08.05+` / `01.09.00.00`**, Bambu Lab chặn lệnh bắt đầu in MQTT từ phần mềm bên thứ 3 (trả về lỗi `HMS 0500-0500-0001-0007`) trừ khi bạn bật **LAN Only Mode + Developer Mode** (nhưng bật LAN Only sẽ tạm ngắt app **Bambu Handy** và **Bambu Cloud**).

Để **giữ nguyên Bambu Handy & Bambu Cloud** khi mang máy ra ngoài mà vẫn gửi in nhanh từ Antigravity / VS Code:

1. Tải và cài **[Bambu Connect](https://wiki.bambulab.com/en/software/bambu-connect)** *(app chính chủ cực nhẹ của Bambu Lab cho Windows / macOS)*.
2. Mở **Bambu Connect** lần đầu và đăng nhập tài khoản Bambu Lab (để đăng ký giao thức `bambu-connect://` và nhận diện máy in).
3. Trong Antigravity / VS Code, chạy lại **Setup Wizard** *(hoặc mở menu **Gửi in**)* — `Bambu-Vscode` sẽ tự động phát hiện Bambu Connect và hiện nút **`Gửi sang Bambu Connect`**.
4. Sau khi slice xong `.gcode.3mf`, chọn **`Gửi sang Bambu Connect`** → hộp thoại gửi in gọn nhẹ sẽ bật lên để bấm **Print** ngay qua LAN/Cloud chính chủ (**không dính lỗi `HMS 0500`**, không cần bật LAN Only).

> **Không muốn cài thêm Bambu Connect?** Bạn vẫn có thể chọn **`Chỉ upload lên thẻ nhớ SD máy in (FTPS)`** (rồi bấm In trên màn hình máy in) hoặc **`Mở trong Bambu Studio`**.

<details>
<summary>Cách tìm IP LAN, Serial và Access Code trên máy in</summary>

- **IP LAN & LAN Access Code (8 ký tự):** Trên màn hình máy in vào **Settings → WLAN / Network** *(không phải mật khẩu tài khoản Bambu Cloud)*.
- **Số Serial:** Trên màn hình máy in vào **Settings → Device Info**, hoặc xem tem phía sau máy (`039...` / `01P...` / `01X...` / `01A...`).
- **Lưu ý chế độ Cloud:** Để xem từ xa qua Bambu Cloud, máy in cần **tắt** *LAN Only Mode* (đang gắn với tài khoản Bambu Lab giống app Bambu Handy).

</details>

---

## Chế độ kết nối

| Chế độ (`connectionMode`) | Cơ chế hoạt động | Phù hợp khi |
| :--- | :--- | :--- |
| **`auto`** *(Mặc định)* | Ưu tiên LAN (`<IP>:8883`), mất LAN sau `4.5s` tự chuyển sang Bambu Cloud, tự dò quay về LAN mỗi 2 phút | Dùng hằng ngày, hay mang laptop ra ngoài |
| **`lan`** | Chỉ kết nối trực tiếp IP nội bộ (`cổng 8883`) | Máy bật *LAN Only Mode*, luôn dùng trong mạng nhà hoặc qua Tailscale/WireGuard VPN |
| **`cloud`** | Kết nối thẳng qua `us.mqtt.bambulab.com:8883` (Global) hoặc `cn.mqtt.bambulab.com:8883` (China) | Luôn theo dõi từ xa, khác VLAN với máy in |

---

## Các lệnh hỗ trợ (`Ctrl+Shift+P`)

| Lệnh | Chức năng |
| :--- | :--- |
| `Bambu Printer: Mở bằng 3D Mesh Viewer` | Mở xem file `.stl`/`.3mf`/`.obj`/`.ply`/`.glb` trong 3D Viewer tích hợp |
| `Bambu Printer: Slice & Gửi in ngay...` | Slice `.stl`/`.3mf` bằng Bambu Studio / OrcaSlicer rồi mở hộp thoại gửi in |
| `Bambu Printer: Slice file (.stl / .3mf)` | Slice ra `.gcode.3mf` kèm báo cáo thời gian in & lượng nhựa |
| `Bambu Printer: Gửi file .3mf lên máy in...` | Upload FTPS / In trực tiếp qua LAN / Mở trong Bambu Studio |
| `Bambu Printer: Mở trong Bambu Studio / OrcaSlicer` | Mở nhanh file `.stl`/`.3mf` trong giao diện slicer |
| `Bambu Printer: Xoá cảnh báo HMS (Clear HMS)` | Gửi lệnh `clean_print_error` để xoá cảnh báo HMS trên máy in |
| `Bambu Printer: Setup Wizard (Cài đặt lần đầu)` | Mở trình hướng dẫn cài đặt / đổi máy in (kèm kiểm tra Bambu Connect) |
| `Bambu Printer: Đăng nhập Bambu Cloud` | Đăng nhập hoặc cập nhật token Bambu Cloud |
| `Bambu Printer: Đăng xuất Bambu Cloud` | Xoá token Bambu Cloud khỏi `SecretStorage` |
| `Bambu Printer: Chuyển chế độ kết nối (Auto / LAN / Cloud)` | Chuyển nhanh kênh kết nối |
| `Bambu Printer: Show Live Details` | Mở bảng tổng quan nhanh (cũng mở khi click thanh trạng thái) |
| `Bambu Printer: Refresh Status` | Gửi lệnh `pushall` cập nhật dữ liệu ngay |
| `Bambu Printer: Rediscover Printer on LAN (SSDP)` | Quét lại IP LAN khi router đổi địa chỉ DHCP |

---

## Tuỳ chỉnh (`Settings` → tìm `bambuStatus`)

| Tuỳ chọn | Mặc định | Mô tả |
| :--- | :--- | :--- |
| `bambuStatus.connectionMode` | `"auto"` | Chế độ kết nối: `"auto"`, `"lan"`, hoặc `"cloud"` |
| `bambuStatus.cloudRegion` | `"global"` | Khu vực Bambu Cloud: `"global"` (`us.mqtt.bambulab.com`) hoặc `"cn"` (`cn.mqtt.bambulab.com`) |
| `bambuStatus.alignment` | `"right"` | Vị trí trên Status Bar (`"right"` hoặc `"left"`) |
| `bambuStatus.priority` | `999` | Thứ tự ưu tiên trên Status Bar (`999` nằm sát `agy-quota` ở `1000`) |
| `bambuStatus.showLayer` | `true` | Hiện `L<hiện tại>/<tổng>` khi đang in |
| `bambuStatus.showTemps` | `true` | Hiện nhiệt độ đầu phun/bàn in (`240°/85°`) |
| `bambuStatus.notifyOnFinish` | `true` | Thông báo khi bản in hoàn tất, tạm dừng hoặc lỗi |
| `bambuStatus.printerName` | `""` | Nhãn ngắn tuỳ chọn trên Status Bar *(để trống sẽ dùng tên model như `A1`)* |
| `bambuStatus.host` | `""` | IP LAN máy in *(để trống để tự đọc từ `mcp_config.json` / SSDP)* |
| `bambuStatus.serial` | `""` | Số Serial máy in |
| `bambuStatus.token` | `""` | LAN Access Code 8 ký tự |
| `bambuStatus.model` | `""` | Mã model (`a1`, `a1mini`, `p1s`, `p1p`, `p2s`, `x1c`, `x1e`, `h2d`, `h2dpro`, `h2s`, `h2c`, `x2d`) |
| `bambuStatus.slicerPath` | `""` | Đường dẫn tới `bambu-studio.exe` / `orca-slicer` *(để trống để tự phát hiện)* |
| `bambuStatus.nozzleDiameter` | `"0.4"` | Đường kính đầu phun (`0.2` / `0.4` / `0.6` / `0.8`) dùng khi slice CLI |
| `bambuStatus.nozzleType` | `""` | Chất liệu đầu phun (`stainless_steel`, `hardened_steel`, `brass`, `tungsten_carbide`) |
| `bambuStatus.nozzleVolumeType` | `"Standard"` | Kiểu lưu lượng đầu phun (`Standard` hoặc `High Flow`) |
| `bambuStatus.bedType` | `"textured_plate"` | Loại tấm bàn in mặc định (`textured_plate`, `hot_plate`, `supertack_plate`, `cool_plate`, `engineering_plate`) |
| `bambuStatus.enableMeshViewer` | `true` | Tự động mở file `.stl`/`.3mf`/`.obj`/`.ply`/`.glb`/`.gltf` trong 3D Mesh Viewer tích hợp |

---

## Bảo mật

- **Không lưu mật khẩu Bambu Cloud:** Mật khẩu chỉ dùng một lần để đổi lấy Access Token.
- **Mã hoá Token Cloud:** Cloud Access Token được lưu trong **`SecretStorage`** của hệ điều hành (Windows DPAPI / macOS Keychain / Linux Secret Service) — không ghi plain-text vào `settings.json`.
- **Xác thực TLS chuẩn cho Cloud:** Kết nối tới `us.mqtt.bambulab.com` / `cn.mqtt.bambulab.com` bật kiểm tra chứng chỉ CA (`rejectUnauthorized: true`) và SNI.
- **Xác nhận an toàn trước khi in:** Luôn hiển thị hộp thoại xác nhận (`modal`) đầy đủ thông số (máy in, file, thời gian, gram nhựa, đầu phun, bàn in, AMS/cuộn ngoài) trước khi gửi lệnh in, tạm dừng hoặc hủy in; tự chặn gửi lệnh mới khi máy đang bận.

---

## Khắc phục sự cố

- **Chưa thấy thanh trạng thái sau khi cài:** Bấm `Ctrl+Shift+P` → **`Developer: Reload Window`**.
- **Báo `Offline` khi mang máy ra ngoài:** Click thanh trạng thái → **`Đăng nhập Bambu Cloud`** và đảm bảo `connectionMode` đang là **`auto`** (hoặc **`cloud`**) và máy in không bật *LAN Only Mode*.
- **Đăng nhập Cloud bị Cloudflare chặn:** Trong bước đăng nhập Bambu Cloud, chọn **`Nhập trực tiếp Cloud Access Token`**.
- **Quét SSDP không thấy máy in:** Kiểm tra máy in đang bật, cùng mạng Wi-Fi/subnet với máy tính, hoặc chọn **`Nhập thủ công`** IP LAN trong Setup Wizard.

---

## Cấu trúc mã nguồn

```text
bambu_MQTT/
├── package.json            # Manifest, Custom Editor 3D, lệnh, menus & Settings
├── extension.js            # Status Bar, Tooltip, QuickPick & điều phối
├── meshViewer.js           # Custom Editor 3D Mesh Viewer + thanh nút Bambu live
├── media/app.html          # Bundle WebGL Three.js từ Antigravity-3D-Mesh-Viewer
├── printWorkflow.js        # Luồng Slice & Gửi in tương tác + kiểm tra an toàn
├── bambuSlicer.js          # Tự tìm Bambu Studio/OrcaSlicer, flatten profile BBL, đọc .3mf
├── bambuPrint.js           # Client Implicit FTPS cổng 990 (TLS reuse) + payload project_file
├── setupWizard.js          # Setup Wizard 4 bước & luồng đăng nhập Cloud
├── bambuMqtt.js            # Client TLS MQTT 3.1.1 thuần Node (LAN + Cloud + Auto failover)
├── bambuCloud.js           # Client Bambu Cloud REST API (auth, 2FA, danh sách máy in)
├── package-vsix.ps1        # Script đóng gói .vsix (không cần vsce)
├── install-antigravity.ps1 # Script build & cài nhanh vào Antigravity IDE
└── README.md
```
