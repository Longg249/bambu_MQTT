'use strict';

const vscode = require('vscode');
const {
  discoverPrintersSsdp,
  findLocalSources,
  testPrinterConnection,
  formatModelLabel,
  normalizeModelCode,
  normalizeConnectionMode,
  MODEL_OPTIONS,
} = require('./bambuMqtt');
const {
  normalizeRegion,
  getRegionInfo,
  fetchCloudUsername,
  sendEmailCode,
  loginWithPassword,
  loginWithVerifyCode,
  loginWithTfaCode,
  fetchCloudDevices,
} = require('./bambuCloud');
const { discoverSlicer } = require('./bambuSlicer');
const { detectBambuConnect, BAMBU_CONNECT_DOCS_URL } = require('./printWorkflow');

const WIZARD_TITLE = 'Bambu Lab Status Bar — Setup Wizard';
const CLOUD_SECRET_KEY = 'bambuStatus.cloudSession';

async function loadCloudSession(context) {
  if (!context || !context.secrets) return null;
  try {
    const raw = await context.secrets.get(CLOUD_SECRET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.accessToken && parsed.username) {
      return {
        region: normalizeRegion(parsed.region),
        email: String(parsed.email || '').trim(),
        username: String(parsed.username).trim(),
        accessToken: String(parsed.accessToken).trim(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function saveCloudSession(context, session) {
  if (!context || !context.secrets) return;
  const payload = {
    region: normalizeRegion(session.region),
    email: String(session.email || '').trim(),
    username: String(session.username || '').trim(),
    accessToken: String(session.accessToken || '').trim(),
  };
  await context.secrets.store(CLOUD_SECRET_KEY, JSON.stringify(payload));
}

async function clearCloudSession(context) {
  if (!context || !context.secrets) return;
  await context.secrets.delete(CLOUD_SECRET_KEY);
}

function isValidHost(value) {
  const s = String(value || '').trim();
  if (!s) return false;
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(s) || /^[a-zA-Z0-9][a-zA-Z0-9.-]{1,252}$/.test(s);
}

function findMatchingLocalToken(serial, sources, currentSettings, cloudDevices = []) {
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
  if (serial && Array.isArray(cloudDevices)) {
    const dev = cloudDevices.find((d) => d.serial === serial && d.accessCode);
    if (dev) {
      return { token: dev.accessCode, label: 'Bambu Cloud' };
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
 * Interactive Bambu Cloud sign-in flow.
 * Saves token securely in VS Code SecretStorage (OS keychain / DPAPI), never plaintext settings.json.
 * Returns { session, devices } or null if cancelled.
 */
async function runCloudLoginFlow(context, defaultRegion = 'global') {
  const regionPick = await vscode.window.showQuickPick(
    [
      {
        label: '$(globe) Global (Quốc tế — us.mqtt.bambulab.com)',
        description: 'Tài khoản Bambu Lab quốc tế (Việt Nam, US, EU, ...)',
        region: 'global',
      },
      {
        label: '$(globe) China (Trung Quốc — cn.mqtt.bambulab.com)',
        description: 'Tài khoản đăng ký tại bambulab.cn',
        region: 'cn',
      },
    ].sort((a, b) => (a.region === normalizeRegion(defaultRegion) ? -1 : b.region === normalizeRegion(defaultRegion) ? 1 : 0)),
    {
      title: 'Bambu Cloud — Chọn khu vực tài khoản',
      placeHolder: 'Chọn khu vực máy chủ Bambu Cloud của tài khoản',
      ignoreFocusOut: true,
    },
  );
  if (!regionPick) return null;
  const region = regionPick.region;

  let method = null;
  let session = null;

  while (!session) {
    if (!method) {
      const methodPick = await vscode.window.showQuickPick(
        [
          {
            label: '$(mail) Đăng nhập bằng Email & Mật khẩu Bambu Lab',
            description: 'Hỗ trợ mã xác thực Email (6 số) và 2FA',
            method: 'password',
          },
          {
            label: '$(key) Nhập trực tiếp Cloud Access Token',
            description: 'Dùng nếu mạng bị Cloudflare chặn hoặc đã có sẵn token',
            method: 'token',
          },
        ],
        {
          title: `Bambu Cloud (${getRegionInfo(region).label}) — Cách đăng nhập`,
          placeHolder: 'Token sẽ được mã hoá lưu trong SecretStorage của hệ điều hành',
          ignoreFocusOut: true,
        },
      );
      if (!methodPick) return null;
      method = methodPick.method;
    }

    if (method === 'token') {
      const tokenInput = await vscode.window.showInputBox({
        title: 'Bambu Cloud — Nhập Access Token',
        prompt: 'Dán JWT Access Token tài khoản Bambu Lab (được lưu mã hoá trong SecretStorage)',
        placeHolder: 'eyJhbGciOi...',
        password: true,
        ignoreFocusOut: true,
        validateInput: (v) => (String(v || '').trim().length >= 20 ? undefined : 'Access Token quá ngắn'),
      });
      if (tokenInput === undefined) return null;
      const accessToken = tokenInput.trim();

      let username = null;
      try {
        username = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Bambu Cloud: Đang kiểm tra Access Token...',
            cancellable: false,
          },
          async () => fetchCloudUsername(accessToken, region),
        );
      } catch (err) {
        const uidInput = await vscode.window.showInputBox({
          title: 'Bambu Cloud — Nhập UID thủ công',
          prompt: `Không tự tách được UID (${err.message}). Nhập UID dạng u_1234567890 hoặc chỉ phần số:`,
          placeHolder: 'Ví dụ: u_1234567890',
          ignoreFocusOut: true,
          validateInput: (v) => (String(v || '').trim().length >= 3 ? undefined : 'Vui lòng nhập UID hợp lệ'),
        });
        if (uidInput === undefined) return null;
        const clean = uidInput.trim();
        username = clean.startsWith('u_') ? clean : `u_${clean}`;
      }

      session = { region, email: '', username, accessToken };
      break;
    }

    // Password + Email Verify / 2FA flow
    const emailInput = await vscode.window.showInputBox({
      title: 'Bambu Cloud — Email tài khoản Bambu Lab',
      prompt: 'Nhập email đăng nhập Bambu Handy / Bambu Studio',
      placeHolder: 'you@example.com',
      ignoreFocusOut: true,
      validateInput: (v) => (/@/.test(String(v || '').trim()) ? undefined : 'Vui lòng nhập địa chỉ email hợp lệ'),
    });
    if (emailInput === undefined) return null;
    const email = emailInput.trim();

    const passwordInput = await vscode.window.showInputBox({
      title: 'Bambu Cloud — Mật khẩu',
      prompt: `Nhập mật khẩu cho ${email} (chỉ dùng để xin token, không bao giờ lưu mật khẩu)`,
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) => (String(v || '').length >= 1 ? undefined : 'Vui lòng nhập mật khẩu'),
    });
    if (passwordInput === undefined) return null;

    let loginRes;
    try {
      loginRes = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Bambu Cloud: Đang đăng nhập...',
          cancellable: false,
        },
        async () => loginWithPassword(email, passwordInput, region),
      );
    } catch (err) {
      loginRes = { status: 'error', message: err.message };
    }

    if (loginRes.status === 'ok') {
      session = { region, email, username: loginRes.username, accessToken: loginRes.accessToken };
      break;
    }

    if (loginRes.status === 'verify_code') {
      let verified = false;
      while (!verified) {
        const codeInput = await vscode.window.showInputBox({
          title: 'Bambu Cloud — Mã xác thực Email (6 số)',
          prompt: `Bambu Lab đã gửi mã 6 số tới ${email}. Nhập mã xác thực (hoặc gõ "resend" để gửi lại):`,
          placeHolder: '123456',
          ignoreFocusOut: true,
          validateInput: (v) => {
            const s = String(v || '').trim();
            if (s.toLowerCase() === 'resend') return undefined;
            return /^\d{6}$/.test(s) ? undefined : 'Nhập đúng 6 chữ số (hoặc gõ "resend" để gửi lại mã)';
          },
        });
        if (codeInput === undefined) return null;

        if (codeInput.trim().toLowerCase() === 'resend') {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: 'Bambu Cloud: Đang gửi lại mã xác thực email...',
              cancellable: false,
            },
            async () => sendEmailCode(email, region),
          );
          void vscode.window.showInformationMessage(`Đã gửi lại mã xác thực tới ${email}.`);
          continue;
        }

        let codeRes;
        try {
          codeRes = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: 'Bambu Cloud: Đang xác thực mã email...',
              cancellable: false,
            },
            async () => loginWithVerifyCode(email, codeInput.trim(), region),
          );
        } catch (err) {
          codeRes = { status: 'error', message: err.message };
        }

        if (codeRes.status === 'ok') {
          session = { region, email, username: codeRes.username, accessToken: codeRes.accessToken };
          verified = true;
        } else if (codeRes.status === 'expired') {
          await sendEmailCode(email, region);
          void vscode.window.showWarningMessage('Mã cũ đã hết hạn — đã tự động gửi mã mới tới email của bạn.');
        } else if (codeRes.status === 'incorrect') {
          void vscode.window.showWarningMessage('Mã xác thực không đúng, hãy thử nhập lại.');
        } else {
          void vscode.window.showErrorMessage(codeRes.message || 'Xác thực thất bại.');
          method = null;
          break;
        }
      }
      if (session) break;
      continue;
    }

    if (loginRes.status === 'tfa' && loginRes.tfaKey) {
      const tfaInput = await vscode.window.showInputBox({
        title: 'Bambu Cloud — Mã xác thực 2 bước (2FA)',
        prompt: 'Nhập mã 6 số từ ứng dụng Authenticator của bạn:',
        placeHolder: '123456',
        ignoreFocusOut: true,
        validateInput: (v) => (/^\d{6}$/.test(String(v || '').trim()) ? undefined : 'Nhập đúng 6 chữ số 2FA'),
      });
      if (tfaInput === undefined) return null;

      let tfaRes;
      try {
        tfaRes = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Bambu Cloud: Đang xác thực mã 2FA...',
            cancellable: false,
          },
          async () => loginWithTfaCode(loginRes.tfaKey, tfaInput.trim(), region),
        );
      } catch (err) {
        tfaRes = { status: 'error', message: err.message };
      }

      if (tfaRes.status === 'ok') {
        session = { region, email, username: tfaRes.username, accessToken: tfaRes.accessToken };
        break;
      }

      const nextPick = await vscode.window.showQuickPick(
        [
          { label: '$(key) Chuyển sang nhập trực tiếp Access Token', action: 'token' },
          { label: '$(refresh) Thử đăng nhập lại', action: 'retry' },
          { label: '$(close) Hủy', action: 'cancel' },
        ],
        {
          title: 'Bambu Cloud — Xác thực 2FA chưa thành công',
          placeHolder: tfaRes.message || 'Không xác thực được 2FA',
          ignoreFocusOut: true,
        },
      );
      if (!nextPick || nextPick.action === 'cancel') return null;
      method = nextPick.action === 'token' ? 'token' : 'password';
      continue;
    }

    // Cloudflare or generic error
    const errChoice = await vscode.window.showQuickPick(
      [
        {
          label: '$(key) Chuyển sang nhập trực tiếp Cloud Access Token',
          description: 'Dùng khi Cloudflare chặn đăng nhập qua API',
          action: 'token',
        },
        {
          label: '$(refresh) Thử nhập lại Email / Mật khẩu',
          action: 'retry',
        },
        {
          label: '$(close) Hủy đăng nhập Bambu Cloud',
          action: 'cancel',
        },
      ],
      {
        title: 'Bambu Cloud — Đăng nhập chưa thành công',
        placeHolder: loginRes.message || 'Không đăng nhập được Bambu Cloud',
        ignoreFocusOut: true,
      },
    );
    if (!errChoice || errChoice.action === 'cancel') return null;
    method = errChoice.action === 'token' ? 'token' : 'password';
  }

  await saveCloudSession(context, session);

  // Fetch bound printers from Bambu Cloud (best-effort)
  let devices = [];
  try {
    devices = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Bambu Cloud: Đang tải danh sách máy in gắn với tài khoản...',
        cancellable: false,
      },
      async () => fetchCloudDevices(session.accessToken, session.region),
    );
  } catch {
    devices = [];
  }

  return { session, devices };
}

/**
 * Interactive multi-step first-time setup wizard supporting LAN, Bambu Cloud, and Auto (LAN -> Cloud).
 * @param {vscode.ExtensionContext} context
 * @param {{ onSaved?: (saved: object, cloudSession: object|null) => void }} options
 * @returns {Promise<boolean>} true if configuration was saved
 */
async function runSetupWizard(context, options = {}) {
  const cfg = vscode.workspace.getConfiguration('bambuStatus');
  const currentSettings = {
    connectionMode: normalizeConnectionMode(cfg.get('connectionMode', 'auto')),
    cloudRegion: normalizeRegion(cfg.get('cloudRegion', 'global')),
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

  let cloudSession = await loadCloudSession(context);
  let cloudDevices = [];

  // --- STEP 1: Choose Connection Mode ---
  const modeItems = [
    {
      label: '$(globe) Tự động: LAN + Bambu Cloud (Khuyên dùng)',
      description: 'Ở nhà dùng LAN nhanh · ra ngoài tự chuyển sang Bambu Cloud',
      mode: 'auto',
    },
    {
      label: '$(home) Chỉ mạng LAN',
      description: 'Không cần đăng nhập Bambu Cloud · dùng khi luôn ở cùng Wi-Fi/VPN',
      mode: 'lan',
    },
    {
      label: '$(cloud) Chỉ Bambu Cloud',
      description: 'Xem từ mọi nơi qua Internet · không cần cấu hình IP LAN',
      mode: 'cloud',
    },
  ];
  const modePick = await vscode.window.showQuickPick(modeItems, {
    title: `${WIZARD_TITLE} (Bước 1/4: Chế độ kết nối)`,
    placeHolder: 'Chọn cách kết nối tới máy in Bambu Lab của bạn',
    ignoreFocusOut: true,
  });
  if (!modePick) return false;
  const connectionMode = modePick.mode;

  // --- STEP 1B: Cloud Login (if Auto or Cloud) ---
  if (connectionMode === 'auto' || connectionMode === 'cloud') {
    if (cloudSession) {
      const accountLabel = cloudSession.email || cloudSession.username;
      const reusePick = await vscode.window.showQuickPick(
        [
          {
            label: `$(account) Tiếp tục với tài khoản Bambu Cloud hiện tại (${accountLabel})`,
            description: getRegionInfo(cloudSession.region).label,
            action: 'reuse',
          },
          {
            label: '$(sign-in) Đăng nhập lại / đổi tài khoản Bambu Cloud',
            action: 'login',
          },
          ...(connectionMode === 'auto'
            ? [{ label: '$(home) Bỏ qua Bambu Cloud (chỉ cài LAN trước)', action: 'skip' }]
            : []),
        ],
        {
          title: `${WIZARD_TITLE} — Tài khoản Bambu Cloud`,
          ignoreFocusOut: true,
        },
      );
      if (!reusePick) return false;
      if (reusePick.action === 'login') {
        const loginOut = await runCloudLoginFlow(context, cloudSession.region);
        if (!loginOut) return false;
        cloudSession = loginOut.session;
        cloudDevices = loginOut.devices;
      } else if (reusePick.action === 'reuse') {
        try {
          cloudDevices = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: 'Bambu Cloud: Đang tải danh sách máy in...',
              cancellable: false,
            },
            async () => fetchCloudDevices(cloudSession.accessToken, cloudSession.region),
          );
        } catch {
          cloudDevices = [];
        }
      }
    } else {
      const loginOut = await runCloudLoginFlow(context, currentSettings.cloudRegion);
      if (!loginOut) return false;
      cloudSession = loginOut.session;
      cloudDevices = loginOut.devices;
    }
  }

  // --- STEP 2: Discover & Choose Printer (Merge SSDP LAN + Cloud Bound + Local Files) ---
  let selected = null;
  let sources = findLocalSources();

  while (!selected) {
    sources = findLocalSources();
    let discovered = [];
    if (connectionMode !== 'cloud') {
      discovered = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Bambu Setup Wizard: Đang quét máy in trong mạng LAN (SSDP)...',
          cancellable: false,
        },
        async () => discoverPrintersSsdp('', 5500),
      );
    }

    // Merge candidates by serial
    const mergedMap = new Map();

    for (const p of discovered) {
      const modelCode = normalizeModelCode(p.model);
      mergedMap.set(p.serial, {
        host: p.host,
        serial: p.serial,
        model: modelCode,
        discoveredName: p.name || '',
        firmware: p.version || '',
        fromLan: true,
        fromCloud: false,
        cloudOnline: false,
      });
    }

    for (const d of cloudDevices) {
      const prev = mergedMap.get(d.serial) || {
        host: currentSettings.serial === d.serial ? currentSettings.host : '',
        serial: d.serial,
        model: '',
        discoveredName: '',
        firmware: '',
        fromLan: false,
        fromCloud: false,
        cloudOnline: false,
      };
      mergedMap.set(d.serial, {
        ...prev,
        model: prev.model || normalizeModelCode(d.model),
        discoveredName: prev.discoveredName || d.name || '',
        fromCloud: true,
        cloudOnline: d.online,
      });
    }

    if (sources.mcp && sources.mcp.serial && !mergedMap.has(sources.mcp.serial)) {
      mergedMap.set(sources.mcp.serial, {
        host: sources.mcp.host || '',
        serial: sources.mcp.serial,
        model: sources.mcp.model || '',
        discoveredName: '',
        firmware: '',
        fromLocal: 'mcp_config.json',
      });
    }

    for (const st of sources.studio) {
      if (mergedMap.has(st.serial)) continue;
      mergedMap.set(st.serial, {
        host: currentSettings.serial === st.serial ? currentSettings.host : '',
        serial: st.serial,
        model: st.model || '',
        discoveredName: '',
        firmware: '',
        fromLocal: 'BambuStudio.conf',
      });
    }

    const items = [];
    for (const p of mergedMap.values()) {
      const modelLabel = formatModelLabel(p.model);
      const badges = [];
      if (p.fromLan) badges.push(`LAN: ${p.host}`);
      if (p.fromCloud) badges.push(p.cloudOnline ? 'Cloud: Online' : 'Cloud: Offline');
      if (p.fromLocal) badges.push(p.fromLocal);

      const tokenMatch = findMatchingLocalToken(p.serial, sources, currentSettings, cloudDevices);
      const detailParts = [`Serial: ${p.serial}`];
      if (p.firmware) detailParts.push(`FW ${p.firmware}`);
      if (connectionMode !== 'cloud') {
        detailParts.push(tokenMatch ? `Access Code: có sẵn (${tokenMatch.label})` : 'Access Code LAN: chưa có');
      }

      const icon = p.fromLan ? '$(layers)' : p.fromCloud ? '$(cloud)' : '$(file-code)';
      items.push({
        label: `${icon} ${p.discoveredName || modelLabel} — Bambu Lab ${modelLabel}`,
        description: badges.join(' · ') || p.host || '',
        detail: detailParts.join(' · '),
        kindChoice: 'candidate',
        printer: p,
      });
    }

    items.push({
      label: '$(edit) Nhập thủ công thông tin máy in...',
      description: connectionMode === 'cloud' ? 'Serial & Model' : 'IP LAN, Serial, Model, Access Code',
      kindChoice: 'manual',
    });

    if (connectionMode !== 'cloud') {
      items.push({
        label: '$(refresh) Quét lại mạng LAN',
        description: 'Bật máy in cùng Wi-Fi/LAN rồi quét lại',
        kindChoice: 'rescan',
      });
    }

    const pick = await vscode.window.showQuickPick(items, {
      title: `${WIZARD_TITLE} (Bước 2/4: Chọn máy in)`,
      placeHolder: items.length > 2
        ? 'Chọn máy in đã tìm thấy hoặc nhập thủ công'
        : 'Chọn máy in hoặc nhập thủ công thông tin',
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

  // --- STEP 3 & 4 LOOP ---
  let host = selected.host || '';
  let serial = selected.serial || '';
  let model = selected.model || '';
  let token = '';
  let forceAskCredentials = Boolean(selected.needsPromptAll);
  const needLan = connectionMode === 'lan';
  const wantLan = connectionMode === 'lan' || connectionMode === 'auto';

  while (true) {
    // Host (required for LAN, optional for Auto if away from home, skipped for Cloud-only)
    if (wantLan && (forceAskCredentials || (!isValidHost(host) && (needLan || !cloudSession)))) {
      const hostInput = await vscode.window.showInputBox({
        title: `${WIZARD_TITLE} (Bước 3/4: Địa chỉ IP LAN máy in)`,
        prompt: needLan
          ? 'Nhập địa chỉ IP LAN của máy in (Settings → WLAN / Network trên máy in)'
          : 'Nhập IP LAN máy in để dùng nhanh khi ở nhà (có thể để trống nếu đang ở ngoài LAN)',
        placeHolder: 'Ví dụ: 192.168.1.100',
        value: host,
        ignoreFocusOut: true,
        validateInput: (v) => {
          const s = String(v || '').trim();
          if (!s && !needLan && cloudSession) return undefined;
          return isValidHost(s) ? undefined : 'Vui lòng nhập địa chỉ IPv4 hoặc hostname hợp lệ (VD: 192.168.1.100)';
        },
      });
      if (hostInput === undefined) return false;
      host = hostInput.trim();
    }

    if (forceAskCredentials || !serial) {
      const serialInput = await vscode.window.showInputBox({
        title: `${WIZARD_TITLE} (Bước 3/4: Số Serial máy in)`,
        prompt: 'Nhập số Serial máy in (Settings → Device Info trên máy in)',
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
      modelItems.sort((a, b) => (a.code === model ? -1 : b.code === model ? 1 : 0));

      const modelPick = await vscode.window.showQuickPick(modelItems, {
        title: `${WIZARD_TITLE} (Bước 3/4: Chọn dòng máy in)`,
        placeHolder: 'Chọn đúng model máy in Bambu Lab của bạn',
        ignoreFocusOut: true,
      });
      if (!modelPick) return false;
      model = modelPick.code;
    }

    // LAN Access Code (only if LAN host is present or mode is LAN-only)
    if (wantLan && (needLan || isValidHost(host))) {
      const localTokenMatch = findMatchingLocalToken(serial, sources, currentSettings, cloudDevices);
      if (!forceAskCredentials && localTokenMatch && !token) {
        const tokenChoice = await vscode.window.showQuickPick(
          [
            {
              label: `$(key) Dùng LAN Access Code đã tìm thấy sẵn (${localTokenMatch.label})`,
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
          prompt: 'Nhập LAN Access Code 8 ký tự (Settings → WLAN / Network trên máy in)',
          placeHolder: 'Nhập 8 ký tự Access Code...',
          value: token || (localTokenMatch ? localTokenMatch.token : ''),
          password: true,
          ignoreFocusOut: true,
          validateInput: (v) => {
            if (!needLan && cloudSession && !String(v || '').trim()) return undefined;
            return String(v || '').trim().length >= 4 ? undefined : 'Vui lòng nhập LAN Access Code';
          },
        });
        if (tokenInput === undefined) return false;
        token = tokenInput.trim();
      }
    }

    // --- STEP 4: Live TLS MQTT Connection Test(s) ---
    const canTestLan = wantLan && isValidHost(host) && Boolean(token);
    const canTestCloud = (connectionMode === 'cloud' || connectionMode === 'auto') && Boolean(cloudSession);

    const { lanRes, cloudRes } = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Bambu Setup Wizard: Đang kiểm tra kết nối TLS MQTT...',
        cancellable: false,
      },
      async () => {
        const [lan, cloud] = await Promise.all([
          canTestLan ? testPrinterConnection({ mode: 'lan', host, serial, token }, 6500) : Promise.resolve(null),
          canTestCloud
            ? testPrinterConnection({
                mode: 'cloud',
                serial,
                cloudUsername: cloudSession.username,
                cloudToken: cloudSession.accessToken,
                cloudRegion: cloudSession.region,
              }, 9000)
            : Promise.resolve(null),
        ]);
        return { lanRes: lan, cloudRes: cloud };
      },
    );

    const anyOk = Boolean((lanRes && lanRes.ok) || (cloudRes && cloudRes.ok));
    const summaryLines = [];
    if (lanRes) {
      summaryLines.push(lanRes.ok ? `LAN OK (${formatTestSummary(lanRes)})` : `LAN: ${lanRes.error}`);
    }
    if (cloudRes) {
      summaryLines.push(cloudRes.ok ? `Cloud OK (${formatTestSummary(cloudRes)})` : `Cloud: ${cloudRes.error}`);
    }
    const summaryText = summaryLines.join(' | ');

    if (anyOk) {
      const savePick = await vscode.window.showQuickPick(
        [
          {
            label: '$(check) Lưu & Hoàn tất (cấu hình hiển thị mặc định)',
            description: 'Bên phải Status Bar · hiện Layer + Nhiệt độ + Thông báo khi xong',
            detail: summaryText,
            mode: 'default',
          },
          {
            label: '$(settings) Tuỳ chỉnh hiển thị trước khi lưu...',
            description: 'Chọn vị trí trái/phải, nhãn ngắn, ẩn/hiện Layer & Nhiệt độ',
            detail: summaryText,
            mode: 'custom',
          },
        ],
        {
          title: `${WIZARD_TITLE} (Bước 4/4: Kết nối thành công!)`,
          placeHolder: `Bambu Lab ${formatModelLabel(model)} — ${summaryText}`,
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
          { title: `${WIZARD_TITLE} — Vị trí thanh trạng thái`, ignoreFocusOut: true },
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

      const finalValues = {
        connectionMode,
        cloudRegion: cloudSession ? cloudSession.region : currentSettings.cloudRegion,
        host,
        serial,
        token,
        model,
        printerName,
        alignment,
        showLayer,
        showTemps,
        notifyOnFinish,
      };
      await saveSettings(finalValues, cloudSession, context, options);
      await checkPrintToolsAfterSetup(finalValues, summaryText);
      return true;
    }

    const failPick = await vscode.window.showQuickPick(
      [
        {
          label: '$(arrow-left) Sửa lại thông tin và thử lại',
          description: summaryText || 'Kết nối thất bại',
          action: 'retry',
        },
        ...(connectionMode !== 'lan'
          ? [{ label: '$(sign-in) Đăng nhập lại Bambu Cloud', action: 'relogin' }]
          : []),
        {
          label: '$(save) Vẫn lưu cấu hình (sẽ tự kết nối khi máy in trực tuyến)',
          description: `${formatModelLabel(model)} · ${connectionMode.toUpperCase()}`,
          action: 'save_anyway',
        },
        { label: '$(close) Hủy cài đặt', action: 'cancel' },
      ],
      {
        title: `${WIZARD_TITLE} (Bước 4/4: Chưa kết nối được)`,
        placeHolder: summaryText || 'Không thể kết nối tới máy in',
        ignoreFocusOut: true,
      },
    );

    if (!failPick || failPick.action === 'cancel') return false;
    if (failPick.action === 'relogin') {
      const loginOut = await runCloudLoginFlow(context, cloudSession ? cloudSession.region : currentSettings.cloudRegion);
      if (loginOut) {
        cloudSession = loginOut.session;
        cloudDevices = loginOut.devices;
      }
      continue;
    }
    if (failPick.action === 'save_anyway') {
      const finalValues = {
        connectionMode,
        cloudRegion: cloudSession ? cloudSession.region : currentSettings.cloudRegion,
        host,
        serial,
        token,
        model,
        printerName: currentSettings.printerName,
        alignment: currentSettings.alignment,
        showLayer: currentSettings.showLayer,
        showTemps: currentSettings.showTemps,
        notifyOnFinish: currentSettings.notifyOnFinish,
      };
      await saveSettings(finalValues, cloudSession, context, options);
      await checkPrintToolsAfterSetup(finalValues, 'Đã lưu cấu hình — sẽ tự kết nối khi máy in trực tuyến.');
      return true;
    }

    forceAskCredentials = true;
  }
}

async function checkPrintToolsAfterSetup(values, summaryText) {
  const slicer = discoverSlicer(String(vscode.workspace.getConfiguration('bambuStatus').get('slicerPath', '') || '').trim());
  const connect = detectBambuConnect();
  const modelLabel = formatModelLabel(values.model);

  if (connect.installed) {
    const toolsInfo = [
      slicer ? `Slicer: ${slicer.displayName}` : 'Chưa thấy Slicer',
      'Bambu Connect: Đã cài',
    ].join(' · ');
    void vscode.window.showInformationMessage(
      `Đã cài đặt xong Bambu Lab ${modelLabel}! ${summaryText} (${toolsInfo})`,
    );
    return;
  }

  // Bambu Connect not detected: offer quick check / download guide right inside Setup Wizard
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: '$(link-external) Tải & cài Bambu Connect (Chính chủ Bambu Lab — khuyên dùng)',
        description: 'Gửi in 1-click mà vẫn giữ Bambu Cloud + Bambu Handy, không cần Developer Mode',
        detail: `Slicer: ${slicer ? slicer.displayName : 'Chưa phát hiện'} · Bambu Connect: Chưa cài (${BAMBU_CONNECT_DOCS_URL})`,
        action: 'download_connect',
      },
      {
        label: '$(check) Hoàn tất — bỏ qua bước cài Bambu Connect',
        description: 'Vẫn xem trạng thái live, slice, upload thẻ SD hoặc mở trong Bambu Studio bình thường',
        detail: `${summaryText}`,
        action: 'done',
      },
    ],
    {
      title: `${WIZARD_TITLE} — Kiểm tra Bambu Connect (tuỳ chọn cho firmware mới)`,
      placeHolder: 'Chưa phát hiện Bambu Connect trên máy — firmware 01.08.05+ cần Bambu Connect hoặc Developer Mode để gửi lệnh in trực tiếp',
      ignoreFocusOut: true,
    },
  );

  if (pick && pick.action === 'download_connect') {
    await vscode.env.openExternal(vscode.Uri.parse(BAMBU_CONNECT_DOCS_URL));
  }

  void vscode.window.showInformationMessage(
    `Đã cài đặt xong Bambu Lab ${modelLabel}! ${summaryText}`,
  );
}

async function saveSettings(values, cloudSession, context, options) {
  const target = vscode.ConfigurationTarget.Global;
  const cfg = vscode.workspace.getConfiguration('bambuStatus');
  await cfg.update('connectionMode', normalizeConnectionMode(values.connectionMode), target);
  await cfg.update('cloudRegion', normalizeRegion(values.cloudRegion), target);
  await cfg.update('host', values.host || '', target);
  await cfg.update('serial', values.serial || '', target);
  await cfg.update('token', values.token || '', target);
  await cfg.update('model', values.model || '', target);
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
    options.onSaved(values, cloudSession);
  }
}

module.exports = {
  CLOUD_SECRET_KEY,
  loadCloudSession,
  saveCloudSession,
  clearCloudSession,
  runCloudLoginFlow,
  runSetupWizard,
};
