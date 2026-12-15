'use strict';

const vscode = require('vscode');
const {
  BambuLanClient,
  resolvePrinterConfig,
  discoverPrintersSsdp,
  normalizeConnectionMode,
} = require('./bambuMqtt');
const {
  loadCloudSession,
  clearCloudSession,
  runCloudLoginFlow,
  runSetupWizard,
} = require('./setupWizard');
const {
  runSliceFlow,
  runPrintFlow,
  runOpenInSlicer,
  runPrinterControl,
  runClearHms,
} = require('./printWorkflow');
const { registerMeshViewer, VIEW_TYPE: MESH_VIEW_TYPE } = require('./meshViewer');
const { normalizeRegion, getRegionInfo } = require('./bambuCloud');

function formatDurationMin(mins) {
  if (mins === null || mins === undefined || !Number.isFinite(mins)) return '--';
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m}p`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}g${String(rem).padStart(2, '0')}p` : `${h}g`;
}

function formatEtaClock(mins) {
  if (mins === null || mins === undefined || !Number.isFinite(mins) || mins <= 0) return '';
  const eta = new Date(Date.now() + mins * 60000);
  return eta.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function progressBar(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const filled = Math.round(clamped / 10);
  return '█'.repeat(filled) + '░'.repeat(10 - filled);
}

function formatTempCompact(nozzle, bed) {
  const n = nozzle && nozzle.actual !== null ? `${Math.round(nozzle.actual)}°` : '--';
  const b = bed && bed.actual !== null ? `${Math.round(bed.actual)}°` : '--';
  return `${n}/${b}`;
}

function formatTempDetail(t) {
  if (!t || t.actual === null) return '--';
  const actual = t.actual.toFixed(1);
  if (t.target !== null && t.target > 0) {
    return `**${actual}°C** / ${Math.round(t.target)}°C`;
  }
  return `**${actual}°C**`;
}

function modeLabel(mode) {
  if (mode === 'lan') return 'Chỉ LAN';
  if (mode === 'cloud') return 'Chỉ Bambu Cloud';
  return 'Auto (LAN → Cloud)';
}

function transportLabel(snap) {
  if (snap.transport === 'cloud') {
    return `☁️ Bambu Cloud (${snap.cloudBroker})`;
  }
  if (snap.transport === 'lan') {
    return `🏠 LAN trực tiếp (${snap.host})`;
  }
  return modeLabel(snap.connectionMode);
}

function stateBadge(snap) {
  if (!snap.connected) return '⚫ Offline';
  if (snap.printError) return '🔴 Lỗi in';
  switch (snap.state) {
    case 'RUNNING': return '🟢 Đang in';
    case 'PREPARE': return '🔵 Đang chuẩn bị';
    case 'PAUSE': return '🟡 Tạm dừng';
    case 'FINISH': return '✅ Hoàn tất';
    case 'FAILED': return '🔴 Thất bại';
    case 'IDLE': return '⚪ Rảnh';
    default: return '🟢 Đã kết nối';
  }
}

function isPreparingStage(stageCode) {
  if (stageCode === null || stageCode === undefined) return false;
  return stageCode > 0 && stageCode < 255 && stageCode !== 5 && stageCode !== 6 && stageCode !== 16;
}

function buildStatusText(snap, opts) {
  if (!snap.configured) {
    return '$(tools) Bambu: Cài đặt ngay';
  }

  const customLabel = opts && opts.overrides && opts.overrides.printerName ? String(opts.overrides.printerName).trim() : '';
  const label = customLabel || snap.model || snap.printerName || 'Bambu';
  const shortLabel = label.length > 12 ? (snap.model || label.slice(0, 10)) : label;
  const temps = opts.showTemps ? formatTempCompact(snap.nozzle, snap.bed) : '';
  const isCloud = snap.transport === 'cloud';
  const baseIcon = isCloud ? '$(cloud)' : '$(layers)';

  if (!snap.connected) {
    if (snap.cloudAuthExpired && !snap.hasLanConfig) {
      return `$(key) ${shortLabel} Hết hạn Cloud`;
    }
    return `$(debug-disconnect) ${shortLabel} Offline`;
  }

  if (!snap.hasData) {
    return `$(sync~spin) ${shortLabel}${isCloud ? ' (Cloud)' : ''}...`;
  }

  if (snap.printError || snap.state === 'FAILED') {
    const parts = [`$(error) ${shortLabel} Lỗi`];
    if (temps) parts.push(temps);
    return parts.join(' · ');
  }

  if (snap.state === 'RUNNING' || snap.state === 'PREPARE') {
    const preparing = snap.state === 'PREPARE' || isPreparingStage(snap.stageCode);
    const icon = preparing ? '$(sync~spin)' : baseIcon;
    const parts = [];
    if (snap.percent !== null) {
      parts.push(`${icon} ${shortLabel} ${snap.percent}%`);
    } else if (preparing && snap.stageLabel) {
      parts.push(`${icon} ${shortLabel} ${snap.stageLabel}`);
    } else {
      parts.push(`${icon} ${shortLabel} Đang in`);
    }
    if (opts.showLayer && snap.totalLayers > 0 && snap.currentLayer !== null) {
      parts.push(`L${snap.currentLayer}/${snap.totalLayers}`);
    }
    if (snap.remainingMin !== null && snap.remainingMin > 0) {
      parts.push(formatDurationMin(snap.remainingMin));
    }
    if (temps) {
      parts.push(temps);
    }
    return parts.join(' · ');
  }

  if (snap.state === 'PAUSE') {
    const parts = [`$(debug-pause) ${shortLabel} Tạm dừng`];
    if (snap.percent !== null) parts[0] += ` ${snap.percent}%`;
    if (temps) parts.push(temps);
    return parts.join(' · ');
  }

  if (snap.state === 'FINISH') {
    const parts = [`$(check) ${shortLabel} Xong`];
    if (temps) parts.push(temps);
    return parts.join(' · ');
  }

  const parts = [`${baseIcon} ${shortLabel} Rảnh`];
  if (temps) parts.push(temps);
  return parts.join(' · ');
}

function buildTooltip(snap) {
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = true;
  md.supportThemeIcons = true;

  if (!snap.configured) {
    md.appendMarkdown('### $(tools) Bambu Lab Printer Status Bar\n\n');
    md.appendMarkdown('Chưa có thông tin kết nối máy in (LAN hoặc Bambu Cloud).\n\n');
    md.appendMarkdown('[$(tools) Mở Setup Wizard cài đặt lần đầu](command:bambuStatus.setupWizard)');
    return md;
  }

  const titleName = snap.printerName
    ? `Bambu Lab ${snap.model} (${snap.printerName})`
    : `Bambu Lab ${snap.model}`;
  const titleIcon = snap.transport === 'cloud' ? '$(cloud)' : '$(layers)';

  md.appendMarkdown(`### ${titleIcon} ${titleName} — ${stateBadge(snap)}\n\n`);

  if (!snap.connected) {
    const target = snap.connectionMode === 'cloud'
      ? snap.cloudBroker
      : (snap.host || snap.cloudBroker || 'chưa cấu hình');
    md.appendMarkdown(`**Chế độ:** ${modeLabel(snap.connectionMode)} · **Đích:** \`${target}\`\n\n`);
    if (snap.error) {
      md.appendMarkdown(`_Chi tiết:_ ${snap.error}\n\n`);
    }
    const actions = ['[$(refresh) Kết nối lại](command:bambuStatus.refresh)'];
    if (snap.cloudAuthExpired || !snap.hasCloudConfig) {
      actions.push('[$(cloud) Đăng nhập Bambu Cloud](command:bambuStatus.cloudLogin)');
    }
    if (snap.connectionMode !== 'cloud') {
      actions.push('[$(radio-tower) Quét LAN](command:bambuStatus.rediscover)');
    }
    actions.push('[$(tools) Setup Wizard](command:bambuStatus.setupWizard)');
    md.appendMarkdown(`---\n${actions.join(' · ')}`);
    return md;
  }

  if (!snap.hasData) {
    md.appendMarkdown(`**Kết nối:** ${transportLabel(snap)}\n\n`);
    md.appendMarkdown('_Đang nhận dữ liệu từ máy in..._');
    return md;
  }

  const isJobRelevant = ['RUNNING', 'PREPARE', 'PAUSE', 'FINISH', 'FAILED'].includes(snap.state);
  if (isJobRelevant && snap.filename) {
    md.appendMarkdown(`**File:** \`${snap.filename}\`\n\n`);
  }

  if (isJobRelevant && snap.percent !== null) {
    const layerText = snap.totalLayers > 0 && snap.currentLayer !== null
      ? ` · Layer **${snap.currentLayer} / ${snap.totalLayers}**`
      : '';
    md.appendMarkdown(`**Tiến độ:** \`${progressBar(snap.percent)}\` **${snap.percent}%**${layerText}\n\n`);
  }

  if ((snap.state === 'RUNNING' || snap.state === 'PREPARE' || snap.state === 'PAUSE') && snap.remainingMin !== null) {
    const eta = formatEtaClock(snap.remainingMin);
    const etaPart = eta ? ` _(xong khoảng ${eta})_` : '';
    md.appendMarkdown(`**Còn lại:** **${formatDurationMin(snap.remainingMin)}**${etaPart}\n\n`);
  }

  if (snap.stageLabel && snap.stageCode !== 255) {
    md.appendMarkdown(`**Giai đoạn:** ${snap.stageLabel}\n\n`);
  }

  if (snap.speedLabel && (snap.state === 'RUNNING' || snap.state === 'PAUSE')) {
    md.appendMarkdown(`**Tốc độ:** ${snap.speedLabel}\n\n`);
  }

  md.appendMarkdown(
    `**Nhiệt độ:** Đầu phun ${formatTempDetail(snap.nozzle)} · Bàn in ${formatTempDetail(snap.bed)}\n\n`,
  );

  if (snap.amsTrays && snap.amsTrays.length > 0) {
    const list = snap.amsTrays
      .map((t) => `#${t.slot} ${t.type}${t.remain !== null ? ` (${t.remain}%)` : ''}`)
      .join(' · ');
    md.appendMarkdown(`**AMS:** ${list}\n\n`);
  } else if (snap.filament && snap.filament.type) {
    md.appendMarkdown(`**Sợi nhựa:** ${snap.filament.type} _(${snap.filament.source})_\n\n`);
  }

  if (snap.printError) {
    md.appendMarkdown(`$(error) **Print Error:** \`0x${snap.printError.toString(16).toUpperCase()}\`\n\n`);
  }
  if (snap.hms && snap.hms.length > 0) {
    const codes = snap.hms.slice(0, 3).map((h) => {
      const attr = Number(h.attr || 0).toString(16).padStart(8, '0').toUpperCase();
      const code = Number(h.code || 0).toString(16).padStart(8, '0').toUpperCase();
      return `\`${attr.slice(0, 4)}-${attr.slice(4)}-${code.slice(0, 4)}-${code.slice(4)}\``;
    }).join(', ');
    md.appendMarkdown(`$(warning) **HMS (${snap.hms.length}):** ${codes}\n\n`);
  }

  const timeStr = snap.lastUpdated
    ? snap.lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '--:--:--';
  const metaParts = [transportLabel(snap)];
  if (snap.wifiSignal) metaParts.push(`Wi-Fi ${snap.wifiSignal}`);
  if (snap.firmware) metaParts.push(`FW ${snap.firmware}`);
  md.appendMarkdown(
    `---\n_${metaParts.join(' · ')} · Live ${timeStr} (0 token)_  \n[$(refresh) Làm mới](command:bambuStatus.refresh) · [$(arrow-swap) Chế độ](command:bambuStatus.switchConnectionMode) · [$(tools) Setup Wizard](command:bambuStatus.setupWizard) · [$(gear) Cài đặt](command:workbench.action.openSettings?%22bambuStatus%22)`,
  );

  return md;
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  let statusBarItem = null;
  let client = null;
  let cloudSession = null;
  let lastSnapshot = null;
  let prevGcodeState = null;
  let meshViewerProvider = null;

  function readSettings() {
    const cfg = vscode.workspace.getConfiguration('bambuStatus');
    return {
      connectionMode: normalizeConnectionMode(cfg.get('connectionMode', 'auto')),
      cloudRegion: normalizeRegion(cfg.get('cloudRegion', 'global')),
      alignment: cfg.get('alignment', 'right') === 'left'
        ? vscode.StatusBarAlignment.Left
        : vscode.StatusBarAlignment.Right,
      priority: Number(cfg.get('priority', 999)) || 999,
      showLayer: Boolean(cfg.get('showLayer', true)),
      showTemps: Boolean(cfg.get('showTemps', true)),
      notifyOnFinish: Boolean(cfg.get('notifyOnFinish', true)),
      overrides: {
        host: cfg.get('host', ''),
        serial: cfg.get('serial', ''),
        token: cfg.get('token', ''),
        model: cfg.get('model', ''),
        printerName: cfg.get('printerName', ''),
      },
    };
  }

  function buildFullConfig(extraOverrides = null) {
    const settings = readSettings();
    const base = resolvePrinterConfig(extraOverrides || settings.overrides);
    return {
      ...base,
      connectionMode: extraOverrides && extraOverrides.connectionMode
        ? normalizeConnectionMode(extraOverrides.connectionMode)
        : settings.connectionMode,
      cloudRegion: (cloudSession && cloudSession.region) || settings.cloudRegion,
      cloudToken: (cloudSession && cloudSession.accessToken) || '',
      cloudUsername: (cloudSession && cloudSession.username) || '',
      cloudEmail: (cloudSession && cloudSession.email) || '',
    };
  }

  function createStatusBar() {
    if (statusBarItem) {
      statusBarItem.dispose();
    }
    const { alignment, priority } = readSettings();
    statusBarItem = vscode.window.createStatusBarItem(alignment, priority);
    statusBarItem.name = 'Bambu Lab Printer Status';
    statusBarItem.command = 'bambuStatus.showDetails';
    statusBarItem.text = '$(sync~spin) Bambu...';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);
  }

  function applySnapshot(snap) {
    if (!statusBarItem) return;
    const settings = readSettings();
    statusBarItem.command = snap.configured
      ? (snap.cloudAuthExpired && !snap.hasLanConfig ? 'bambuStatus.cloudLogin' : 'bambuStatus.showDetails')
      : 'bambuStatus.setupWizard';
    statusBarItem.text = buildStatusText(snap, settings);
    statusBarItem.tooltip = buildTooltip(snap);

    if (!snap.configured) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      return;
    }

    if (snap.cloudAuthExpired && !snap.connected) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else if (snap.connected && (snap.printError || snap.state === 'FAILED')) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else if (snap.connected && (snap.state === 'PAUSE' || (snap.hms && snap.hms.length > 0))) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      statusBarItem.backgroundColor = undefined;
    }

    if (settings.notifyOnFinish && snap.connected && snap.hasData) {
      if (prevGcodeState === 'RUNNING' && snap.state === 'FINISH') {
        const job = snap.filename ? `: ${snap.filename}` : '';
        void vscode.window.showInformationMessage(`Bambu Lab ${snap.model} đã in xong${job}!`);
      } else if (prevGcodeState === 'RUNNING' && snap.state === 'FAILED') {
        const job = snap.filename ? `: ${snap.filename}` : '';
        void vscode.window.showErrorMessage(`Bambu Lab ${snap.model} gặp lỗi khi in${job}!`);
      } else if (prevGcodeState === 'RUNNING' && snap.state === 'PAUSE') {
        void vscode.window.showWarningMessage(
          `Bambu Lab ${snap.model} đã tạm dừng (${snap.stageLabel || 'Pause'}).`,
        );
      }
      if (snap.state && snap.state !== 'CONNECTED' && snap.state !== 'OFFLINE') {
        prevGcodeState = snap.state;
      }
    }
  }

  async function initClient() {
    cloudSession = await loadCloudSession(context);
    const printerCfg = buildFullConfig();

    client = new BambuLanClient(printerCfg);
    client.on('update', (snap) => {
      lastSnapshot = snap;
      applySnapshot(snap);
      if (meshViewerProvider) {
        meshViewerProvider.broadcastPrinterStatus(snap);
      }
    });
    client.start();

    if (!client.isConfigured()) {
      const alreadyPrompted = context.globalState
        ? Boolean(context.globalState.get('bambuStatus.wizardPrompted'))
        : false;
      if (!alreadyPrompted) {
        if (context.globalState) {
          void context.globalState.update('bambuStatus.wizardPrompted', true);
        }
        void vscode.window
          .showInformationMessage(
            'Bambu Lab Printer Status Bar chưa được cấu hình. Mở Setup Wizard để cài đặt (hỗ trợ cả LAN và Bambu Cloud)?',
            'Mở Setup Wizard',
            'Để sau',
          )
          .then((choice) => {
            if (choice === 'Mở Setup Wizard') {
              void vscode.commands.executeCommand('bambuStatus.setupWizard');
            }
          });
      }
      return;
    }

    if (context.globalState && !context.globalState.get('bambuStatus.wizardCompleted')) {
      void context.globalState.update('bambuStatus.wizardCompleted', true);
    }

    // Background one-shot SSDP query when LAN is enabled to enrich name & firmware
    if (printerCfg.connectionMode !== 'cloud') {
      void discoverPrintersSsdp(printerCfg.serial, 4000).then((found) => {
        if (!client || found.length === 0) return;
        const match = printerCfg.serial
          ? found.find((d) => d.serial === printerCfg.serial)
          : found[0];
        if (match) {
          client.discoveredInfo = match;
          if (!client.config.host && match.host) {
            client.config.host = match.host;
            client.reconnectNow();
          } else if (lastSnapshot) {
            lastSnapshot = client.getSnapshot();
            applySnapshot(lastSnapshot);
          }
        }
      });
    }
  }

  createStatusBar();
  meshViewerProvider = registerMeshViewer(context, () => lastSnapshot);
  void initClient();

  context.subscriptions.push(
    vscode.commands.registerCommand('bambuStatus.open3dViewer', async (uri) => {
      let targetUri = uri;
      if (!targetUri || !targetUri.fsPath) {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'Mở file 3D trong Viewer',
          filters: { 'Mô hình 3D (.stl, .3mf, .obj, .ply, .glb, .gltf)': ['stl', '3mf', 'obj', 'ply', 'glb', 'gltf'] },
        });
        targetUri = picked && picked[0];
      }
      if (!targetUri) return;
      await vscode.commands.executeCommand('vscode.openWith', targetUri, MESH_VIEW_TYPE);
    }),

    vscode.commands.registerCommand('bambuStatus.sliceFile', async (uri) => {
      await runSliceFlow(uri, context, client, { autoProceedToPrint: false });
    }),

    vscode.commands.registerCommand('bambuStatus.sliceAndPrint', async (uri) => {
      await runSliceFlow(uri, context, client, { autoProceedToPrint: true });
    }),

    vscode.commands.registerCommand('bambuStatus.printFile', async (uri) => {
      await runPrintFlow(uri, context, client);
    }),

    vscode.commands.registerCommand('bambuStatus.openInSlicer', async (uri) => {
      await runOpenInSlicer(uri);
    }),

    vscode.commands.registerCommand('bambuStatus.clearHms', async () => {
      await runClearHms(client);
    }),

    vscode.commands.registerCommand('bambuStatus.setupWizard', async () => {
      await runSetupWizard(context, {
        onSaved: (saved, newCloudSession) => {
          cloudSession = newCloudSession || null;
          if (client) {
            client.updateConfig(buildFullConfig(saved));
          }
          createStatusBar();
          if (client) {
            lastSnapshot = client.getSnapshot();
            applySnapshot(lastSnapshot);
          }
        },
      });
    }),

    vscode.commands.registerCommand('bambuStatus.cloudLogin', async () => {
      const settings = readSettings();
      const loginOut = await runCloudLoginFlow(context, settings.cloudRegion);
      if (!loginOut) return;
      cloudSession = loginOut.session;
      await vscode.workspace
        .getConfiguration('bambuStatus')
        .update('cloudRegion', cloudSession.region, vscode.ConfigurationTarget.Global);

      // If no serial is configured yet and Cloud returned a printer, fill it automatically
      const cfg = vscode.workspace.getConfiguration('bambuStatus');
      if (!cfg.get('serial') && loginOut.devices.length > 0) {
        const dev = loginOut.devices[0];
        await cfg.update('serial', dev.serial, vscode.ConfigurationTarget.Global);
        if (!cfg.get('model') && dev.model) {
          await cfg.update('model', dev.model.toLowerCase(), vscode.ConfigurationTarget.Global);
        }
      }

      if (client) {
        client.cloudAuthExpired = false;
        client.updateConfig(buildFullConfig());
        client.reconnectNow();
      }
      const who = cloudSession.email || cloudSession.username;
      void vscode.window.showInformationMessage(
        `Đã đăng nhập Bambu Cloud (${who} · ${getRegionInfo(cloudSession.region).label})!`,
      );
    }),

    vscode.commands.registerCommand('bambuStatus.cloudLogout', async () => {
      await clearCloudSession(context);
      cloudSession = null;
      if (client) {
        client.updateConfig(buildFullConfig());
      }
      void vscode.window.showInformationMessage('Đã đăng xuất và xoá token Bambu Cloud khỏi SecretStorage.');
    }),

    vscode.commands.registerCommand('bambuStatus.switchConnectionMode', async () => {
      const currentMode = readSettings().connectionMode;
      const pick = await vscode.window.showQuickPick(
        [
          {
            label: '$(globe) Auto: LAN → Bambu Cloud',
            description: currentMode === 'auto' ? 'Đang dùng' : 'Ở nhà dùng LAN, ra ngoài tự sang Cloud',
            mode: 'auto',
          },
          {
            label: '$(home) Chỉ mạng LAN',
            description: currentMode === 'lan' ? 'Đang dùng' : 'Kết nối trực tiếp IP nội bộ',
            mode: 'lan',
          },
          {
            label: '$(cloud) Chỉ Bambu Cloud',
            description: currentMode === 'cloud' ? 'Đang dùng' : 'Kết nối qua Internet (us/cn.mqtt.bambulab.com)',
            mode: 'cloud',
          },
        ],
        {
          title: 'Bambu Lab — Chế độ kết nối',
          placeHolder: 'Chọn chế độ kết nối mong muốn',
        },
      );
      if (!pick) return;

      if ((pick.mode === 'cloud' || pick.mode === 'auto') && !cloudSession && pick.mode === 'cloud') {
        const loginOut = await runCloudLoginFlow(context, readSettings().cloudRegion);
        if (!loginOut) return;
        cloudSession = loginOut.session;
      }

      await vscode.workspace
        .getConfiguration('bambuStatus')
        .update('connectionMode', pick.mode, vscode.ConfigurationTarget.Global);

      if (client) {
        client.updateConfig(buildFullConfig({ ...readSettings().overrides, connectionMode: pick.mode }));
      }
      void vscode.window.showInformationMessage(`Đã chuyển sang chế độ: ${modeLabel(pick.mode)}`);
    }),

    vscode.commands.registerCommand('bambuStatus.refresh', () => {
      if (!client) return;
      client.updateConfig(buildFullConfig());
      if (statusBarItem) {
        statusBarItem.text = `$(sync~spin) ${lastSnapshot?.model || 'Bambu'}...`;
      }
      if (client.activeTransport === 'cloud' && client.config.connectionMode === 'auto') {
        void client.checkLanReturn().then((switched) => {
          if (!switched && client) client.requestPushAll();
        });
      } else {
        client.requestPushAll();
      }
    }),

    vscode.commands.registerCommand('bambuStatus.rediscover', async () => {
      if (!client) return;
      if (statusBarItem) {
        statusBarItem.text = '$(sync~spin) Đang quét LAN...';
      }
      const discovered = await discoverPrintersSsdp(client.config.serial, 5000);
      const match = client.config.serial
        ? discovered.find((d) => d.serial === client.config.serial) || discovered[0]
        : discovered[0];
      if (match) {
        client.discoveredInfo = match;
        client.config.host = match.host;
        if (!client.config.serial && match.serial) client.config.serial = match.serial;
        client.reconnectNow('lan');
        void vscode.window.showInformationMessage(
          `Tìm thấy máy in ${match.name || match.model} tại ${match.host}`,
        );
      } else {
        if (lastSnapshot) applySnapshot(lastSnapshot);
        void vscode.window.showWarningMessage('Không phát hiện máy in Bambu nào đang bật trên mạng LAN.');
      }
    }),

    vscode.commands.registerCommand('bambuStatus.showDetails', async () => {
      if (client && client.connected) client.requestPushAll();
      const snap = client ? client.getSnapshot() : lastSnapshot;
      const items = [];

      if (snap && snap.connected && snap.hasData) {
        items.push({
          label: `${stateBadge(snap)} — Bambu Lab ${snap.model}${snap.printerName ? ` (${snap.printerName})` : ''}`,
          description: transportLabel(snap),
          detail: snap.filename ? `File: ${snap.filename}` : `Serial: ${snap.serial}`,
          action: 'refresh',
        });

        if (snap.percent !== null && ['RUNNING', 'PREPARE', 'PAUSE', 'FINISH'].includes(snap.state)) {
          const eta = formatEtaClock(snap.remainingMin);
          items.push({
            label: `$(layers) Tiến độ: ${snap.percent}%${snap.totalLayers > 0 ? ` · Layer ${snap.currentLayer}/${snap.totalLayers}` : ''}`,
            description: snap.remainingMin !== null ? `Còn ${formatDurationMin(snap.remainingMin)}${eta ? ` (xong ~${eta})` : ''}` : '',
            detail: progressBar(snap.percent),
            action: 'refresh',
          });
        }

        const nActual = snap.nozzle.actual !== null ? `${snap.nozzle.actual.toFixed(1)}°C` : '--';
        const nTarget = snap.nozzle.target ? ` / ${Math.round(snap.nozzle.target)}°C` : '';
        const bActual = snap.bed.actual !== null ? `${snap.bed.actual.toFixed(1)}°C` : '--';
        const bTarget = snap.bed.target ? ` / ${Math.round(snap.bed.target)}°C` : '';
        items.push({
          label: `$(flame) Đầu phun: ${nActual}${nTarget} · Bàn in: ${bActual}${bTarget}`,
          description: snap.speedLabel || '',
          detail: snap.filament && snap.filament.type ? `Sợi nhựa: ${snap.filament.type} (${snap.filament.source})` : undefined,
          action: 'refresh',
        });

        if (snap.amsTrays && snap.amsTrays.length > 0) {
          items.push({
            label: `$(package) AMS: ${snap.amsTrays.map((t) => `#${t.slot} ${t.type}`).join(' · ')}`,
            action: 'refresh',
          });
        }
      } else {
        items.push({
          label: '$(debug-disconnect) Máy in đang Offline hoặc chưa kết nối',
          description: modeLabel(snap?.connectionMode || 'auto'),
          detail: snap?.error || 'Kiểm tra máy in đã bật hoặc đăng nhập Bambu Cloud để xem từ xa',
          action: 'refresh',
        });
      }

      items.push(
        { label: '$(eye) Mở file 3D trong Mesh Viewer...', description: 'Xem .stl, .3mf, .obj, .ply, .glb kèm đo kích thước & overhang', action: 'open3dViewer' },
        { label: '$(rocket) Slice & Gửi in file STL / 3MF...', description: 'Slice bằng Bambu Studio / OrcaSlicer rồi in ngay', action: 'sliceAndPrint' },
        { label: '$(layers) Chỉ Slice file STL / 3MF thành .gcode.3mf...', description: 'Xuất file .gcode.3mf kèm thời gian & lượng nhựa', action: 'sliceFile' },
        { label: '$(cloud-upload) Gửi file .3mf đã slice lên máy in...', description: 'Upload FTPS / In trực tiếp / Mở trong Slicer', action: 'printFile' },
        ...(snap && snap.connected && snap.state === 'RUNNING'
          ? [
              { label: '$(debug-pause) Tạm dừng bản in (Pause)', action: 'pause' },
              { label: '$(debug-stop) Hủy bản in (Stop)', action: 'stop' },
            ]
          : []),
        ...(snap && snap.connected && snap.state === 'PAUSE'
          ? [
              { label: '$(play) Tiếp tục bản in (Resume)', action: 'resume' },
              { label: '$(debug-stop) Hủy bản in (Stop)', action: 'stop' },
            ]
          : []),
        ...(snap && snap.connected && (snap.printError || (snap.hms && snap.hms.length > 0))
          ? [{ label: '$(clear-all) Xoá cảnh báo HMS / lỗi in trên máy', description: 'Gửi lệnh clean_print_error', action: 'clearHms' }]
          : []),
        { label: '$(refresh) Làm mới ngay (pushall)', description: 'Cập nhật tức thì (0 token)', action: 'refresh' },
        {
          label: `$(arrow-swap) Chế độ kết nối: ${modeLabel(snap?.connectionMode || 'auto')}`,
          description: 'Chuyển giữa Auto (LAN → Cloud) / Chỉ LAN / Chỉ Cloud',
          action: 'switchMode',
        },
        cloudSession
          ? {
              label: `$(cloud) Bambu Cloud: Đã đăng nhập (${cloudSession.email || cloudSession.username})`,
              description: 'Bấm để đăng nhập lại hoặc đổi tài khoản',
              action: 'cloudLogin',
            }
          : {
              label: '$(cloud) Đăng nhập Bambu Cloud (xem từ xa ngoài LAN)',
              description: 'Lưu token mã hoá trong SecretStorage',
              action: 'cloudLogin',
            },
        ...(cloudSession
          ? [{ label: '$(sign-out) Đăng xuất Bambu Cloud', description: 'Xoá token Cloud khỏi SecretStorage', action: 'cloudLogout' }]
          : []),
        { label: '$(radio-tower) Quét lại IP máy in qua LAN (SSDP)', description: 'Dùng khi router đổi IP máy in', action: 'rediscover' },
        { label: '$(tools) Setup Wizard (Cài đặt lần đầu / Đổi máy in)', description: 'Cài đặt LAN + Bambu Cloud & test kết nối', action: 'wizard' },
        { label: '$(gear) Cài đặt thanh trạng thái', description: 'Mở Settings: bambuStatus', action: 'settings' },
      );

      const picked = await vscode.window.showQuickPick(items, {
        title: `Bambu Lab ${snap?.model || 'Printer'} — Trạng thái trực tiếp`,
        placeHolder: 'Chọn hành động hoặc nhấn Esc để đóng',
      });

      if (picked?.action === 'open3dViewer') {
        await vscode.commands.executeCommand('bambuStatus.open3dViewer');
      } else if (picked?.action === 'sliceAndPrint') {
        await vscode.commands.executeCommand('bambuStatus.sliceAndPrint');
      } else if (picked?.action === 'sliceFile') {
        await vscode.commands.executeCommand('bambuStatus.sliceFile');
      } else if (picked?.action === 'printFile') {
        await vscode.commands.executeCommand('bambuStatus.printFile');
      } else if (picked?.action === 'pause' || picked?.action === 'resume' || picked?.action === 'stop') {
        await runPrinterControl(picked.action, client);
      } else if (picked?.action === 'clearHms') {
        await runClearHms(client);
      } else if (picked?.action === 'refresh') {
        await vscode.commands.executeCommand('bambuStatus.refresh');
      } else if (picked?.action === 'switchMode') {
        await vscode.commands.executeCommand('bambuStatus.switchConnectionMode');
      } else if (picked?.action === 'cloudLogin') {
        await vscode.commands.executeCommand('bambuStatus.cloudLogin');
      } else if (picked?.action === 'cloudLogout') {
        await vscode.commands.executeCommand('bambuStatus.cloudLogout');
      } else if (picked?.action === 'rediscover') {
        await vscode.commands.executeCommand('bambuStatus.rediscover');
      } else if (picked?.action === 'wizard') {
        await vscode.commands.executeCommand('bambuStatus.setupWizard');
      } else if (picked?.action === 'settings') {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'bambuStatus');
      }
    }),

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('bambuStatus.alignment') || e.affectsConfiguration('bambuStatus.priority')) {
        createStatusBar();
        if (lastSnapshot) applySnapshot(lastSnapshot);
      } else if (e.affectsConfiguration('bambuStatus.showLayer') || e.affectsConfiguration('bambuStatus.showTemps')) {
        if (lastSnapshot) applySnapshot(lastSnapshot);
      }
      if (
        e.affectsConfiguration('bambuStatus.connectionMode') ||
        e.affectsConfiguration('bambuStatus.cloudRegion') ||
        e.affectsConfiguration('bambuStatus.host') ||
        e.affectsConfiguration('bambuStatus.serial') ||
        e.affectsConfiguration('bambuStatus.token') ||
        e.affectsConfiguration('bambuStatus.model') ||
        e.affectsConfiguration('bambuStatus.printerName')
      ) {
        if (client) {
          client.updateConfig(buildFullConfig());
        }
      }
    }),

    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && client) {
        if (!client.connected) {
          client.reconnectNow();
        } else if (client.activeTransport === 'cloud' && client.config.connectionMode === 'auto') {
          void client.checkLanReturn();
          const ageMs = client.lastUpdated ? Date.now() - client.lastUpdated.getTime() : Infinity;
          if (ageMs > 60000) client.requestPushAll();
        } else {
          const ageMs = client.lastUpdated ? Date.now() - client.lastUpdated.getTime() : Infinity;
          if (ageMs > 15000) client.requestPushAll();
        }
      }
    }),

    {
      dispose() {
        if (client) client.dispose();
        if (statusBarItem) statusBarItem.dispose();
      },
    },
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
