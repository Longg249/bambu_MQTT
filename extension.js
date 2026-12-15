'use strict';

const vscode = require('vscode');
const {
  BambuLanClient,
  resolvePrinterConfig,
  discoverPrintersSsdp,
} = require('./bambuMqtt');
const { runSetupWizard } = require('./setupWizard');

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

function isConfigComplete(cfg) {
  return Boolean(cfg && cfg.host && cfg.serial && cfg.token);
}

function buildStatusText(snap, opts) {
  if (!snap.host || !snap.serial || !snap.tokenPresent) {
    return '$(tools) Bambu: Cài đặt ngay';
  }
  const customLabel = opts && opts.overrides && opts.overrides.printerName ? String(opts.overrides.printerName).trim() : '';
  const label = customLabel || snap.model || snap.printerName || 'Bambu';
  const shortLabel = label.length > 12 ? (snap.model || label.slice(0, 10)) : label;
  const temps = opts.showTemps ? formatTempCompact(snap.nozzle, snap.bed) : '';

  if (!snap.connected) {
    return `$(debug-disconnect) ${shortLabel} Offline`;
  }

  if (!snap.hasData) {
    return `$(sync~spin) ${shortLabel}...`;
  }

  if (snap.printError || snap.state === 'FAILED') {
    const parts = [`$(error) ${shortLabel} Lỗi`];
    if (temps) parts.push(temps);
    return parts.join(' · ');
  }

  if (snap.state === 'RUNNING' || snap.state === 'PREPARE') {
    const preparing = snap.state === 'PREPARE' || isPreparingStage(snap.stageCode);
    const icon = preparing ? '$(sync~spin)' : '$(layers)';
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

  // IDLE or other connected state
  const parts = [`$(layers) ${shortLabel} Rảnh`];
  if (temps) parts.push(temps);
  return parts.join(' · ');
}

function buildTooltip(snap) {
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = true;
  md.supportThemeIcons = true;

  if (!snap.host || !snap.serial || !snap.tokenPresent) {
    md.appendMarkdown('### $(tools) Bambu Lab Printer Status Bar\n\n');
    md.appendMarkdown('Chưa có thông tin kết nối máy in (IP LAN, Serial hoặc Access Code).\n\n');
    md.appendMarkdown('[$(tools) Mở Setup Wizard cài đặt lần đầu](command:bambuStatus.setupWizard)');
    return md;
  }

  const titleName = snap.printerName
    ? `Bambu Lab ${snap.model} (${snap.printerName})`
    : `Bambu Lab ${snap.model}`;

  md.appendMarkdown(`### $(layers) ${titleName} — ${stateBadge(snap)}\n\n`);

  if (!snap.connected) {
    md.appendMarkdown(`**Trạng thái:** Không kết nối được tới \`${snap.host || 'chưa cấu hình'}\`\n\n`);
    if (snap.error) {
      md.appendMarkdown(`_Chi tiết:_ ${snap.error}\n\n`);
    }
    md.appendMarkdown(
      `---\n[$(refresh) Kết nối lại](command:bambuStatus.refresh) · [$(radio-tower) Quét LAN](command:bambuStatus.rediscover) · [$(tools) Setup Wizard](command:bambuStatus.setupWizard)`,
    );
    return md;
  }

  if (!snap.hasData) {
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
  const metaParts = [snap.host];
  if (snap.wifiSignal) metaParts.push(`Wi-Fi ${snap.wifiSignal}`);
  if (snap.firmware) metaParts.push(`FW ${snap.firmware}`);
  md.appendMarkdown(
    `---\n_${metaParts.join(' · ')} · Live ${timeStr} (0 token)_  \n[$(refresh) Làm mới](command:bambuStatus.refresh) · [$(radio-tower) Quét LAN](command:bambuStatus.rediscover) · [$(tools) Setup Wizard](command:bambuStatus.setupWizard) · [$(gear) Cài đặt](command:workbench.action.openSettings?%22bambuStatus%22)`,
  );

  return md;
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  let statusBarItem = null;
  let client = null;
  let lastSnapshot = null;
  let prevGcodeState = null;

  function readSettings() {
    const cfg = vscode.workspace.getConfiguration('bambuStatus');
    return {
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

  function enrichSnapshot(rawSnap) {
    const tokenPresent = Boolean(client && client.config && client.config.token);
    return { ...rawSnap, tokenPresent };
  }

  function applySnapshot(rawSnap) {
    if (!statusBarItem) return;
    const snap = enrichSnapshot(rawSnap);
    const settings = readSettings();
    const configured = Boolean(snap.host && snap.serial && snap.tokenPresent);
    statusBarItem.command = configured ? 'bambuStatus.showDetails' : 'bambuStatus.setupWizard';
    statusBarItem.text = buildStatusText(snap, settings);
    statusBarItem.tooltip = buildTooltip(snap);

    if (!configured) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      return;
    }

    if (snap.connected && (snap.printError || snap.state === 'FAILED')) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else if (snap.connected && (snap.state === 'PAUSE' || (snap.hms && snap.hms.length > 0))) {
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      statusBarItem.backgroundColor = undefined;
    }

    // State transition notifications (only after live RUNNING -> FINISH/FAILED/PAUSE)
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

  function startClient() {
    const settings = readSettings();
    const printerCfg = resolvePrinterConfig(settings.overrides);
    client = new BambuLanClient(printerCfg);
    client.on('update', (snap) => {
      lastSnapshot = snap;
      applySnapshot(snap);
    });
    client.start();

    if (!isConfigComplete(printerCfg)) {
      const alreadyPrompted = context.globalState
        ? Boolean(context.globalState.get('bambuStatus.wizardPrompted'))
        : false;
      if (!alreadyPrompted) {
        if (context.globalState) {
          void context.globalState.update('bambuStatus.wizardPrompted', true);
        }
        void vscode.window
          .showInformationMessage(
            'Bambu Lab Printer Status Bar chưa được cấu hình. Mở Setup Wizard để tự động quét máy in trong mạng LAN?',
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

    // Background one-shot SSDP query to enrich friendly name & firmware (and find IP if missing)
    void discoverPrintersSsdp(printerCfg.serial, 3500).then((found) => {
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

  createStatusBar();
  startClient();

  context.subscriptions.push(
    vscode.commands.registerCommand('bambuStatus.setupWizard', async () => {
      await runSetupWizard(context, {
        onSaved: (saved) => {
          if (client) {
            client.updateConfig(resolvePrinterConfig(saved));
          }
          createStatusBar();
          if (client) {
            lastSnapshot = client.getSnapshot();
            applySnapshot(lastSnapshot);
          }
        },
      });
    }),

    vscode.commands.registerCommand('bambuStatus.refresh', () => {
      if (!client) return;
      const settings = readSettings();
      client.updateConfig(resolvePrinterConfig(settings.overrides));
      if (statusBarItem) {
        statusBarItem.text = `$(sync~spin) ${lastSnapshot?.model || 'Bambu'}...`;
      }
      client.requestPushAll();
    }),

    vscode.commands.registerCommand('bambuStatus.rediscover', async () => {
      if (!client) return;
      if (statusBarItem) {
        statusBarItem.text = '$(sync~spin) Đang quét LAN...';
      }
      const discovered = await discoverPrintersSsdp(client.config.serial, 4000);
      const match = client.config.serial
        ? discovered.find((d) => d.serial === client.config.serial) || discovered[0]
        : discovered[0];
      if (match) {
        client.discoveredInfo = match;
        client.config.host = match.host;
        if (!client.config.serial && match.serial) client.config.serial = match.serial;
        client.reconnectNow();
        void vscode.window.showInformationMessage(
          `Tìm thấy máy in ${match.name || match.model} tại ${match.host}`,
        );
      } else {
        if (lastSnapshot) applySnapshot(lastSnapshot);
        void vscode.window.showWarningMessage('Không phát hiện máy in Bambu nào đang bật trên mạng LAN.');
      }
    }),

    vscode.commands.registerCommand('bambuStatus.showDetails', async () => {
      if (client) client.requestPushAll();
      const snap = client ? client.getSnapshot() : lastSnapshot;
      const items = [];

      if (snap && snap.connected && snap.hasData) {
        items.push({
          label: `${stateBadge(snap)} — Bambu Lab ${snap.model}${snap.printerName ? ` (${snap.printerName})` : ''}`,
          description: snap.stageLabel && snap.stageCode !== 255 ? snap.stageLabel : snap.host,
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
          description: snap?.host || 'Chưa cấu hình',
          detail: snap?.error || 'Kiểm tra máy in đã bật và cùng mạng LAN',
          action: 'refresh',
        });
      }

      items.push(
        { label: '$(refresh) Làm mới ngay (pushall)', description: 'Kết nối trực tiếp LAN MQTT (0 token)', action: 'refresh' },
        { label: '$(radio-tower) Quét lại IP máy in qua LAN (SSDP)', description: 'Dùng khi router đổi IP máy in', action: 'rediscover' },
        { label: '$(tools) Setup Wizard (Cài đặt lần đầu / Đổi máy in)', description: 'Quét LAN, nhập Access Code & test kết nối', action: 'wizard' },
        { label: '$(gear) Cài đặt thanh trạng thái', description: 'Mở Settings: bambuStatus', action: 'settings' },
      );

      const picked = await vscode.window.showQuickPick(items, {
        title: `Bambu Lab ${snap?.model || 'Printer'} — Trạng thái trực tiếp`,
        placeHolder: 'Chọn hành động hoặc nhấn Esc để đóng',
      });

      if (picked?.action === 'refresh') {
        await vscode.commands.executeCommand('bambuStatus.refresh');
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
        e.affectsConfiguration('bambuStatus.host') ||
        e.affectsConfiguration('bambuStatus.serial') ||
        e.affectsConfiguration('bambuStatus.token') ||
        e.affectsConfiguration('bambuStatus.model') ||
        e.affectsConfiguration('bambuStatus.printerName')
      ) {
        if (client) {
          client.updateConfig(resolvePrinterConfig(readSettings().overrides));
        }
      }
    }),

    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && client) {
        if (!client.connected) {
          client.reconnectNow();
        } else {
          const ageMs = client.lastUpdated ? Date.now() - client.lastUpdated.getTime() : Infinity;
          if (ageMs > 15000) {
            client.requestPushAll();
          }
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
