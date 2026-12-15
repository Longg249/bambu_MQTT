'use strict';

const vscode = require('vscode');
const {
  discoverPrintersSsdp,
  findLocalSources,
  testPrinterConnection,
  formatModelLabel,
  normalizeModelCode,
  MODEL_OPTIONS,
} = require('./bambuMqtt');

const WIZARD_TITLE = 'Bambu Lab Status Bar — Setup Wizard';

function isValidHost(value) {
  const s = String(value || '').trim();
  if (!s) return false;
  // IPv4 or clean local hostname
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(s) || /^[a-zA-Z0-9][a-zA-Z0-9.-]{1,252}$/.test(s);
}

function findMatchingLocalToken(serial, sources, currentSettings) {
  if (currentSettings.token && (!serial || !currentSettings.serial || currentSettings.serial === serial)) {
    return { token: currentSettings.token, label: 'Settings hiện tại' };
  }
  if (sources.mcp && sources.mcp.token && (!serial || !sources.mcp.serial || sources.mcp.serial === serial)) {
    return { token: sources.mcp.token, label: 'mcp_config.json' };
  }
  if (Array.isArray(sources.studio)) {
    const exact = serial
      ? sources.studio.find((s) => s.serial === serial && s.token)
      : sources.studio.find((s) => s.token);
    if (exact) {
      return { token: exact.token, label: 'BambuStudio.conf' };
    }
  }
  return null;
}

function formatTestSummary(res) {
  if (!res || !res.ok) return '';
  if (!res.hasTelemetry) return 'Đã xác thực MQTT thành công!';
  const parts = [];
  if (res.state === 'RUNNING') {
    parts.push(res.percent !== null ? `Đang in ${res.percent}%` : 'Đang in');
  } else if (res.state === 'PAUSE') {
    parts.push('Tạm dừng');
  } else if (res.state === 'FINISH') {
    parts.push('Đã in xong');
  } else if (res.state === 'IDLE') {
    parts.push('Rảnh');
  } else {
    parts.push(res.state);
  }
  if (res.nozzle !== null || res.bed !== null) {
    const n = res.nozzle !== null ? `${Math.round(res.nozzle)}°C` : '--';
    const b = res.bed !== null ? `${Math.round(res.bed)}°C` : '--';
    parts.push(`Đầu phun ${n} / Bàn in ${b}`);
  }
  return parts.join(' · ');
}

/**
 * Interactive 4-step first-time setup wizard for Bambu Lab Printer Status Bar.
 * @param {vscode.ExtensionContext} context
 * @param {{ onSaved?: (saved: object) => void }} options
 * @returns {Promise<boolean>} true if configuration was saved
 */
async function runSetupWizard(context, options = {}) {
  const cfg = vscode.workspace.getConfiguration('bambuStatus');
  const currentSettings = {
    host: String(cfg.get('host', '') || '').trim(),
    serial: String(cfg.get('serial', '') || '').trim(),
    token: String(cfg.get('token', '') || '').trim(),
    model: normalizeModelCode(cfg.get('model', '')),
    printerName: String(cfg.get('printerName', '') || '').trim(),
    alignment: cfg.get('alignment', 'right'),
    showLayer: Boolean(cfg.get('showLayer', true)),
    showTemps: Boolean(cfg.get('showTemps', true)),
    notifyOnFinish: Boolean(cfg.get('notifyOnFinish', true)),
  };

  // --- STEP 1: Auto-discover LAN printers + inspect local configs ---
  let selected = null;
  let sources = findLocalSources();

  while (!selected) {
    sources = findLocalSources();
    const discovered = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Bambu Setup Wizard: Đang quét máy in trong mạng LAN (SSDP)...',
        cancellable: false,
      },
      async () => discoverPrintersSsdp('', 5500),
    );

    const items = [];

    for (const p of discovered) {
      const modelCode = normalizeModelCode(p.model);
      const modelLabel = formatModelLabel(modelCode || p.model);
      const tokenMatch = findMatchingLocalToken(p.serial, sources, currentSettings);
      const detailParts = [`Serial: ${p.serial}`];
      if (p.version) detailParts.push(`FW ${p.version}`);
      detailParts.push(
        tokenMatch
          ? `Access Code: có sẵn (${tokenMatch.label})`
          : 'Access Code: cần nhập từ màn hình máy in',
      );
      items.push({
        label: `$(layers) ${p.name || modelLabel} — Bambu Lab ${modelLabel}`,
        description: p.host,
        detail: detailParts.join(' · '),
        kindChoice: 'discovered',
        printer: {
          host: p.host,
          serial: p.serial,
          model: modelCode,
          discoveredName: p.name || '',
          discoveredInfo: p,
        },
      });
    }

    // Also offer saved mcp_config.json / BambuStudio.conf printer if not currently broadcasting SSDP
    const discoveredSerials = new Set(discovered.map((d) => d.serial));
    if (sources.mcp && sources.mcp.serial && !discoveredSerials.has(sources.mcp.serial)) {
      const modelLabel = formatModelLabel(sources.mcp.model);
      items.push({
        label: `$(file-code) Bambu Lab ${modelLabel} (từ mcp_config.json)`,
        description: sources.mcp.host || 'Chưa có IP',
        detail: `Serial: ${sources.mcp.serial} · Access Code: ${sources.mcp.token ? 'có sẵn' : 'chưa có'}`,
        kindChoice: 'local',
        printer: {
          host: sources.mcp.host,
          serial: sources.mcp.serial,
          model: sources.mcp.model,
          discoveredName: '',
        },
      });
    }
    for (const st of sources.studio) {
      if (discoveredSerials.has(st.serial)) continue;
      if (sources.mcp && sources.mcp.serial === st.serial) continue;
      const modelLabel = formatModelLabel(st.model);
      items.push({
        label: `$(desktop-download) Bambu Lab ${modelLabel} (từ BambuStudio.conf)`,
        description: 'Cần nhập IP LAN',
        detail: `Serial: ${st.serial} · Access Code: ${st.token ? 'có sẵn' : 'chưa có'}`,
        kindChoice: 'local',
        printer: {
          host: currentSettings.host || '',
          serial: st.serial,
          model: st.model,
          discoveredName: '',
        },
      });
    }

    items.push(
      {
        label: '$(edit) Nhập thủ công thông tin máy in...',
        description: 'IP LAN, Serial, Model, Access Code',
        kindChoice: 'manual',
      },
      {
        label: '$(refresh) Quét lại mạng LAN',
        description: 'Bật máy in cùng Wi-Fi/LAN rồi quét lại',
        kindChoice: 'rescan',
      },
    );

    const pick = await vscode.window.showQuickPick(items, {
      title: `${WIZARD_TITLE} (Bước 1/4: Chọn máy in)`,
      placeHolder: discovered.length > 0
        ? `Tìm thấy ${discovered.length} máy in trên LAN — chọn máy hoặc nhập thủ công`
        : 'Không phát hiện máy in đang bật qua SSDP — chọn từ cấu hình sẵn hoặc nhập thủ công',
      ignoreFocusOut: true,
    });

    if (!pick) return false;
    if (pick.kindChoice === 'rescan') continue;

    if (pick.kindChoice === 'manual') {
      selected = {
        host: currentSettings.host || (sources.mcp && sources.mcp.host) || '',
        serial: currentSettings.serial || (sources.mcp && sources.mcp.serial) || '',
        model: currentSettings.model || (sources.mcp && sources.mcp.model) || '',
        discoveredName: '',
        needsPromptAll: true,
      };
    } else {
      selected = {
        ...pick.printer,
        needsPromptAll: false,
      };
    }
  }

  // --- STEP 2, 3, 4 LOOP (allows going back to fix IP/Access Code if live test fails) ---
  let host = selected.host || '';
  let serial = selected.serial || '';
  let model = selected.model || '';
  let token = '';
  let forceAskCredentials = Boolean(selected.needsPromptAll);

  while (true) {
    // --- STEP 2: Confirm / enter Host, Serial, Model ---
    if (forceAskCredentials || !isValidHost(host)) {
      const hostInput = await vscode.window.showInputBox({
        title: `${WIZARD_TITLE} (Bước 2/4: Địa chỉ IP LAN máy in)`,
        prompt: 'Nhập địa chỉ IP LAN của máy in (xem trên máy in: Settings → WLAN / Network)',
        placeHolder: 'Ví dụ: 192.168.1.100',
        value: host,
        ignoreFocusOut: true,
        validateInput: (v) => (isValidHost(v) ? undefined : 'Vui lòng nhập địa chỉ IPv4 hoặc hostname hợp lệ (VD: 192.168.1.100)'),
      });
      if (hostInput === undefined) return false;
      host = hostInput.trim();
    }

    if (forceAskCredentials || !serial) {
      const serialInput = await vscode.window.showInputBox({
        title: `${WIZARD_TITLE} (Bước 2/4: Số Serial máy in)`,
        prompt: 'Nhập số Serial máy in (xem trên máy in: Settings → Device Info, VD: 03900D... / 01P... / 01X...)',
        placeHolder: 'Ví dụ: 01P00A123456789',
        value: serial,
        ignoreFocusOut: true,
        validateInput: (v) => (String(v || '').trim().length >= 8 ? undefined : 'Số Serial thường dài 15 ký tự (tối thiểu 8 ký tự)'),
      });
      if (serialInput === undefined) return false;
      serial = serialInput.trim();
    }

    if (forceAskCredentials || !model) {
      const modelItems = MODEL_OPTIONS.map((m) => ({
        label: m.label,
        description: m.code === model ? `${m.code} (đã nhận diện)` : m.code,
        code: m.code,
      }));
      // Move detected model to top for 1-Enter confirmation
      modelItems.sort((a, b) => (a.code === model ? -1 : b.code === model ? 1 : 0));

      const modelPick = await vscode.window.showQuickPick(modelItems, {
        title: `${WIZARD_TITLE} (Bước 2/4: Chọn dòng máy in)`,
        placeHolder: 'Chọn đúng model máy in Bambu Lab của bạn',
        ignoreFocusOut: true,
      });
      if (!modelPick) return false;
      model = modelPick.code;
    }

    // --- STEP 3: LAN Access Code ---
    const localTokenMatch = findMatchingLocalToken(serial, sources, currentSettings);
    if (!forceAskCredentials && localTokenMatch && !token) {
      const tokenChoice = await vscode.window.showQuickPick(
        [
          {
            label: `$(key) Dùng Access Code đã tìm thấy sẵn (${localTokenMatch.label})`,
            description: `${localTokenMatch.token.length} ký tự — tự động điền ẩn`,
            choice: 'reuse',
          },
          {
            label: '$(edit) Nhập LAN Access Code mới thủ công',
            description: 'Xem tại Settings → WLAN / Network trên màn hình máy in',
            choice: 'manual',
          },
        ],
        {
          title: `${WIZARD_TITLE} (Bước 3/4: LAN Access Code)`,
          placeHolder: 'Chọn nguồn LAN Access Code (mã 8 ký tự trên máy in)',
          ignoreFocusOut: true,
        },
      );
      if (!tokenChoice) return false;
      if (tokenChoice.choice === 'reuse') {
        token = localTokenMatch.token;
      }
    }

    if (forceAskCredentials || !token) {
      const tokenInput = await vscode.window.showInputBox({
        title: `${WIZARD_TITLE} (Bước 3/4: LAN Access Code)`,
        prompt: 'Nhập LAN Access Code 8 ký tự (Settings → WLAN / Network trên máy in, không phải mật khẩu Bambu Cloud)',
        placeHolder: 'Nhập 8 ký tự Access Code...',
        value: token || (localTokenMatch ? localTokenMatch.token : ''),
        password: true,
        ignoreFocusOut: true,
        validateInput: (v) => (String(v || '').trim().length >= 4 ? undefined : 'Vui lòng nhập LAN Access Code'),
      });
      if (tokenInput === undefined) return false;
      token = tokenInput.trim();
    }

    // --- STEP 4: Live TLS MQTT Connection Test ---
    const testResult = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Bambu Setup Wizard: Đang kiểm tra kết nối TLS MQTT tới ${host}:8883...`,
        cancellable: false,
      },
      async () => testPrinterConnection({ host, serial, token }, 8000),
    );

    if (testResult.ok) {
      const summary = formatTestSummary(testResult);
      const savePick = await vscode.window.showQuickPick(
        [
          {
            label: '$(check) Lưu & Hoàn tất (cấu hình hiển thị mặc định)',
            description: 'Bên phải Status Bar · hiện Layer + Nhiệt độ + Thông báo khi xong',
            detail: `Kết nối OK: ${summary}`,
            mode: 'default',
          },
          {
            label: '$(settings) Tuỳ chỉnh hiển thị trước khi lưu...',
            description: 'Chọn vị trí trái/phải, nhãn ngắn, ẩn/hiện Layer & Nhiệt độ',
            detail: `Kết nối OK: ${summary}`,
            mode: 'custom',
          },
        ],
        {
          title: `${WIZARD_TITLE} (Bước 4/4: Kết nối thành công!)`,
          placeHolder: `Bambu Lab ${formatModelLabel(model)} (${host}) — ${summary}`,
          ignoreFocusOut: true,
        },
      );
      if (!savePick) return false;

      let alignment = currentSettings.alignment || 'right';
      let showLayer = currentSettings.showLayer;
      let showTemps = currentSettings.showTemps;
      let notifyOnFinish = currentSettings.notifyOnFinish;
      let printerName = currentSettings.printerName;

      if (savePick.mode === 'custom') {
        const alignPick = await vscode.window.showQuickPick(
          [
            { label: 'Bên phải Status Bar (cạnh agy-quota)', value: 'right' },
            { label: 'Bên trái Status Bar', value: 'left' },
          ],
          {
            title: `${WIZARD_TITLE} — Vị trí thanh trạng thái`,
            ignoreFocusOut: true,
          },
        );
        if (!alignPick) return false;
        alignment = alignPick.value;

        const nameInput = await vscode.window.showInputBox({
          title: `${WIZARD_TITLE} — Nhãn hiển thị ngắn`,
          prompt: `Để trống để hiện tên model (${formatModelLabel(model)}), hoặc nhập tên ngắn tuỳ thích${selected.discoveredName ? ` (VD: ${selected.discoveredName})` : ''}`,
          value: printerName,
          ignoreFocusOut: true,
        });
        if (nameInput === undefined) return false;
        printerName = nameInput.trim();

        const featurePicks = await vscode.window.showQuickPick(
          [
            { label: 'Hiện Layer (VD: L9/193)', key: 'showLayer', picked: showLayer },
            { label: 'Hiện nhiệt độ đầu phun / bàn in (VD: 240°/85°)', key: 'showTemps', picked: showTemps },
            { label: 'Thông báo khi bản in hoàn tất / tạm dừng / lỗi', key: 'notifyOnFinish', picked: notifyOnFinish },
          ],
          {
            title: `${WIZARD_TITLE} — Tuỳ chọn hiển thị`,
            canPickMany: true,
            ignoreFocusOut: true,
          },
        );
        if (!featurePicks) return false;
        const chosenKeys = new Set(featurePicks.map((p) => p.key));
        showLayer = chosenKeys.has('showLayer');
        showTemps = chosenKeys.has('showTemps');
        notifyOnFinish = chosenKeys.has('notifyOnFinish');
      }

      await saveSettings({ host, serial, token, model, printerName, alignment, showLayer, showTemps, notifyOnFinish }, context, options);
      void vscode.window.showInformationMessage(
        `Đã cài đặt xong Bambu Lab ${formatModelLabel(model)} (${host})! ${summary}`,
      );
      return true;
    }

    // Connection test failed — let user fix or save anyway
    const failPick = await vscode.window.showQuickPick(
      [
        {
          label: '$(arrow-left) Sửa lại IP / Serial / Access Code và thử lại',
          description: testResult.error || 'Kết nối thất bại',
          action: 'retry',
        },
        {
          label: '$(save) Vẫn lưu cấu hình (sẽ tự kết nối khi bật máy in)',
          description: `${host} · ${formatModelLabel(model)}`,
          action: 'save_anyway',
        },
        {
          label: '$(close) Hủy cài đặt',
          action: 'cancel',
        },
      ],
      {
        title: `${WIZARD_TITLE} (Bước 4/4: Chưa kết nối được)`,
        placeHolder: testResult.error || 'Không thể kết nối tới máy in',
        ignoreFocusOut: true,
      },
    );

    if (!failPick || failPick.action === 'cancel') return false;
    if (failPick.action === 'save_anyway') {
      await saveSettings(
        {
          host,
          serial,
          token,
          model,
          printerName: currentSettings.printerName,
          alignment: currentSettings.alignment,
          showLayer: currentSettings.showLayer,
          showTemps: currentSettings.showTemps,
          notifyOnFinish: currentSettings.notifyOnFinish,
        },
        context,
        options,
      );
      void vscode.window.showInformationMessage(
        `Đã lưu cấu hình Bambu Lab ${formatModelLabel(model)} (${host}). Thanh trạng thái sẽ tự kết nối khi máy in bật.`,
      );
      return true;
    }

    // Retry with explicit prompts
    forceAskCredentials = true;
  }
}

async function saveSettings(values, context, options) {
  const target = vscode.ConfigurationTarget.Global;
  const cfg = vscode.workspace.getConfiguration('bambuStatus');
  await cfg.update('host', values.host, target);
  await cfg.update('serial', values.serial, target);
  await cfg.update('token', values.token, target);
  await cfg.update('model', values.model, target);
  await cfg.update('printerName', values.printerName || '', target);
  await cfg.update('alignment', values.alignment || 'right', target);
  await cfg.update('showLayer', Boolean(values.showLayer), target);
  await cfg.update('showTemps', Boolean(values.showTemps), target);
  await cfg.update('notifyOnFinish', Boolean(values.notifyOnFinish), target);

  if (context && context.globalState) {
    await context.globalState.update('bambuStatus.wizardCompleted', true);
    await context.globalState.update('bambuStatus.wizardPrompted', true);
  }
  if (options && typeof options.onSaved === 'function') {
    options.onSaved(values);
  }
}

module.exports = {
  runSetupWizard,
};
