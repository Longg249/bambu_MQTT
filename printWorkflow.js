'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const vscode = require('vscode');
const {
  BED_TYPE_OPTIONS,
  discoverSlicer,
  readBambuStudioPresets,
  listProfilesForModel,
  sliceModelFile,
  inspect3mfFile,
} = require('./bambuSlicer');
const {
  resolveRemotePrintTarget,
  uploadFileFtps,
  buildProjectFileCommand,
  hasAuthControlRejection,
} = require('./bambuPrint');
const { normalizeModelCode, formatModelLabel } = require('./bambuMqtt');

const STATE_LAST_PROCESS = 'bambuStatus.lastProcess';
const STATE_LAST_FILAMENT = 'bambuStatus.lastFilament';
const STATE_LAST_BED = 'bambuStatus.lastBedType';

function formatSecondsDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--';
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${totalMin}p`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}g ${String(m).padStart(2, '0')}p` : `${h}g`;
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getActiveModelUri() {
  // 1. Standard text editor
  const activeEditorUri = vscode.window.activeTextEditor?.document?.uri;
  if (activeEditorUri && activeEditorUri.scheme === 'file' && /\.(stl|3mf)$/i.test(activeEditorUri.fsPath)) {
    return activeEditorUri;
  }
  // 2. Custom editor tab (e.g. mesh-viewer viewing .stl / .3mf)
  const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
  const tabUri = activeTab?.input?.uri;
  if (tabUri && tabUri.scheme === 'file' && /\.(stl|3mf)$/i.test(tabUri.fsPath)) {
    return tabUri;
  }
  return null;
}

async function resolveTargetFilePath(uriArg, allowStl = true) {
  if (uriArg && uriArg.fsPath && fs.existsSync(uriArg.fsPath)) {
    return uriArg.fsPath;
  }
  if (typeof uriArg === 'string' && fs.existsSync(uriArg)) {
    return uriArg;
  }

  const active = getActiveModelUri();
  if (active && fs.existsSync(active.fsPath)) {
    if (allowStl || /\.3mf$/i.test(active.fsPath)) {
      return active.fsPath;
    }
  }

  const filters = allowStl
    ? { 'Mô hình 3D (.stl, .3mf)': ['stl', '3mf'] }
    : { 'Bản in 3MF (.3mf)': ['3mf'] };

  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: allowStl ? 'Chọn file STL / 3MF' : 'Chọn file .3mf đã slice',
    filters,
  });
  return picked && picked[0] ? picked[0].fsPath : null;
}

function getSlicerOrNotify() {
  const cfg = vscode.workspace.getConfiguration('bambuStatus');
  const overridePath = String(cfg.get('slicerPath', '') || '').trim();
  const slicer = discoverSlicer(overridePath);
  if (!slicer) {
    void vscode.window
      .showErrorMessage(
        'Không tìm thấy Bambu Studio hoặc OrcaSlicer. Hãy cài Bambu Studio hoặc đặt đường dẫn tại Settings → bambuStatus.slicerPath.',
        'Mở Settings',
      )
      .then((btn) => {
        if (btn === 'Mở Settings') {
          void vscode.commands.executeCommand('workbench.action.openSettings', 'bambuStatus.slicerPath');
        }
      });
    return null;
  }
  return slicer;
}

const BAMBU_CONNECT_DOCS_URL = 'https://wiki.bambulab.com/en/software/bambu-connect';

/**
 * Detects whether Bambu Connect is installed (checks standard paths + Windows URL scheme registry).
 * Returns { installed: boolean, path: string }.
 */
function detectBambuConnect() {
  if (process.platform === 'darwin') {
    const macPaths = [
      '/Applications/Bambu Connect.app',
      path.join(os.homedir(), 'Applications', 'Bambu Connect.app'),
    ];
    for (const p of macPaths) {
      if (fs.existsSync(p)) return { installed: true, path: p };
    }
    return { installed: false, path: '' };
  }

  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const winPaths = [
      path.join(localApp, 'Programs', 'bambu-connect', 'Bambu Connect.exe'),
      path.join(localApp, 'Programs', 'Bambu Connect', 'Bambu Connect.exe'),
      path.join(localApp, 'bambu-connect', 'Bambu Connect.exe'),
      path.join(pf, 'Bambu Connect', 'Bambu Connect.exe'),
    ];
    for (const p of winPaths) {
      if (p && fs.existsSync(p)) return { installed: true, path: p };
    }
    // Check registered bambu-connect:// URL protocol handler (covers any custom install directory)
    for (const key of ['HKCU\\Software\\Classes\\bambu-connect', 'HKCR\\bambu-connect']) {
      try {
        execFileSync('reg', ['query', key], { windowsHide: true, stdio: 'ignore', timeout: 2000 });
        return { installed: true, path: 'bambu-connect://' };
      } catch {
        // Key not registered
      }
    }
    return { installed: false, path: '' };
  }

  // Linux
  const linuxPaths = ['/usr/bin/bambu-connect', '/usr/local/bin/bambu-connect', '/opt/Bambu Connect/bambu-connect'];
  for (const p of linuxPaths) {
    if (fs.existsSync(p)) return { installed: true, path: p };
  }
  return { installed: false, path: '' };
}

function isBambuConnectInstalled() {
  return detectBambuConnect().installed;
}

async function openFileInBambuConnect(filePath) {
  const absPath = path.resolve(filePath);
  const name = path.basename(absPath)
    .replace(/\.gcode\.3mf$/i, '')
    .replace(/\.3mf$/i, '')
    .replace(/\.gcode$/i, '')
    .trim() || 'Bambu print';
  const url = new URL('bambu-connect://import-file');
  url.searchParams.set('path', absPath);
  url.searchParams.set('name', name);
  url.searchParams.set('version', '1.0.0');
  await vscode.env.openExternal(vscode.Uri.parse(url.toString()));
}

function openFileInSlicerGui(slicer, filePath) {
  const child = spawn(slicer.executable, [path.resolve(filePath)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
}

function formatSliceSummary(inspection) {
  const parts = [];
  if (inspection.predictionSec) parts.push(`Thời gian: ${formatSecondsDuration(inspection.predictionSec)}`);
  if (inspection.weightGrams) {
    const fType = inspection.filaments?.[0]?.type ? ` (${inspection.filaments[0].type})` : '';
    parts.push(`Nhựa: ${inspection.weightGrams.toFixed(1)}g${fType}`);
  }
  if (inspection.layerHeight) parts.push(`Layer: ${inspection.layerHeight}mm`);
  if (inspection.plates && inspection.plates.length > 1) parts.push(`${inspection.plates.length} plates`);
  return parts.join(' · ') || formatFileSize(inspection.fileSize);
}

/**
 * Interactive Slice flow: pick Process, Filament, Bed/Support, run Bambu Studio / OrcaSlicer CLI,
 * inspect generated .gcode.3mf, and offer Print / Open in Slicer / Reveal.
 */
async function runSliceFlow(uriArg, context, client, { autoProceedToPrint = false } = {}) {
  const inputPath = await resolveTargetFilePath(uriArg, true);
  if (!inputPath) return null;

  // If user chose "Slice & Print" on an already-sliced .3mf, offer skipping slicing
  if (autoProceedToPrint && /\.3mf$/i.test(inputPath)) {
    try {
      const existing = inspect3mfFile(inputPath);
      if (existing.isSliced) {
        const skipPick = await vscode.window.showQuickPick(
          [
            {
              label: '$(rocket) File này đã được slice — Gửi in luôn',
              description: formatSliceSummary(existing),
              action: 'print',
            },
            {
              label: '$(layers) Slice lại với profile mới',
              description: path.basename(inputPath),
              action: 'reslice',
            },
          ],
          { title: `Bambu Printer — ${path.basename(inputPath)}` },
        );
        if (!skipPick) return null;
        if (skipPick.action === 'print') {
          await runPrintFlow(inputPath, context, client);
          return inputPath;
        }
      }
    } catch {
      // Proceed to slice
    }
  }

  const slicer = getSlicerOrNotify();
  if (!slicer) return null;

  const cfg = vscode.workspace.getConfiguration('bambuStatus');
  const snap = client ? client.getSnapshot() : null;
  const modelCode = normalizeModelCode(cfg.get('model', '') || (client && client.config.model) || 'a1');
  const nozzleDiameter = String(cfg.get('nozzleDiameter', '0.4') || '0.4').trim();
  const nozzleType = String(cfg.get('nozzleType', '') || '').trim();
  const nozzleVolumeType = String(cfg.get('nozzleVolumeType', 'Standard') || 'Standard').trim();

  const profiles = listProfilesForModel(slicer.profilesRoot, modelCode, nozzleDiameter, slicer.kind);
  if (!profiles.machine) {
    void vscode.window.showErrorMessage(
      `Không tìm thấy machine profile "${formatModelLabel(modelCode)} ${nozzleDiameter} nozzle" trong ${slicer.displayName}. Kiểm tra Settings → bambuStatus.model / nozzleDiameter.`,
    );
    return null;
  }

  const studioPresets = readBambuStudioPresets();
  const lastProcess = context.globalState?.get(STATE_LAST_PROCESS) || studioPresets?.process || '';
  const lastFilament = context.globalState?.get(STATE_LAST_FILAMENT) || studioPresets?.filament || '';
  const lastBedId = context.globalState?.get(STATE_LAST_BED) || String(cfg.get('bedType', 'textured_plate') || 'textured_plate');
  const loadedFilamentType = snap?.filament?.type || snap?.amsTrays?.[0]?.type || '';

  // Step 1: Process preset
  const processItems = profiles.processes.map((p) => ({
    label: `${p.isUser ? '$(star-full) ' : ''}${p.name}`,
    description: p.name === lastProcess ? 'Mặc định gần nhất' : (p.isUser ? 'Profile cá nhân' : ''),
    name: p.name,
  }));
  processItems.sort((a, b) => {
    if (a.name === lastProcess) return -1;
    if (b.name === lastProcess) return 1;
    if (a.name.includes('0.20mm Standard')) return -1;
    if (b.name.includes('0.20mm Standard')) return 1;
    return 0;
  });

  const procPick = await vscode.window.showQuickPick(processItems, {
    title: `Slice (${path.basename(inputPath)}) — Bước 1/3: Chọn chất lượng in`,
    placeHolder: `${profiles.machine} · ${slicer.displayName}`,
    ignoreFocusOut: true,
  });
  if (!procPick) return null;

  // Step 2: Filament preset (prioritize loaded filament type on printer & user presets)
  const filamentItems = profiles.filaments.map((f) => {
    const matchesLoaded = loadedFilamentType && f.name.toLowerCase().includes(loadedFilamentType.toLowerCase());
    const descParts = [];
    if (f.name === lastFilament) descParts.push('Gần nhất');
    if (matchesLoaded) descParts.push(`Khớp máy in (${loadedFilamentType})`);
    if (f.isUser) descParts.push('Profile cá nhân');
    return {
      label: `${f.isUser ? '$(star-full) ' : ''}${f.name}`,
      description: descParts.join(' · '),
      name: f.name,
      score: (f.name === lastFilament ? 100 : 0) + (matchesLoaded ? 50 : 0) + (f.isUser ? 20 : 0),
    };
  });
  filamentItems.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const filaPick = await vscode.window.showQuickPick(filamentItems, {
    title: `Slice (${path.basename(inputPath)}) — Bước 2/3: Chọn loại nhựa`,
    placeHolder: loadedFilamentType
      ? `Máy in đang báo nhựa: ${loadedFilamentType} — gõ để lọc (VD: PLA, PETG, TPU)`
      : 'Gõ để lọc loại nhựa (VD: PLA, PETG, ABS, TPU)',
    ignoreFocusOut: true,
  });
  if (!filaPick) return null;

  // Step 3: Quick options (Bed plate + Support + Infill)
  const defaultBed = BED_TYPE_OPTIONS.find((b) => b.id === lastBedId) || BED_TYPE_OPTIONS[0];
  const optPick = await vscode.window.showQuickPick(
    [
      {
        label: `$(check) Slice nhanh — ${defaultBed.slicerName} · Không Support`,
        description: `${procPick.name} · ${filaPick.name}`,
        mode: 'quick_no_support',
      },
      {
        label: `$(layers) Slice nhanh + Bật Auto Tree Support — ${defaultBed.slicerName}`,
        description: 'Tự tạo support dạng cây (Tree Auto)',
        mode: 'quick_tree_support',
      },
      {
        label: '$(settings) Tuỳ chỉnh thêm (Loại bàn in / Support / Infill / Auto-Orient)...',
        mode: 'custom',
      },
    ],
    {
      title: `Slice (${path.basename(inputPath)}) — Bước 3/3: Bàn in & Tuỳ chọn`,
      ignoreFocusOut: true,
    },
  );
  if (!optPick) return null;

  let bedOption = defaultBed;
  let enableSupport = optPick.mode === 'quick_tree_support' ? true : false;
  let infillPercent = null;
  let orient = false;

  if (optPick.mode === 'custom') {
    const bedPick = await vscode.window.showQuickPick(
      BED_TYPE_OPTIONS.map((b) => ({
        label: b.label,
        description: b.id === lastBedId ? 'Gần nhất' : b.id,
        bed: b,
      })),
      { title: 'Chọn loại tấm bàn in', ignoreFocusOut: true },
    );
    if (!bedPick) return null;
    bedOption = bedPick.bed;

    const supPick = await vscode.window.showQuickPick(
      [
        { label: 'Không bật Support', value: false },
        { label: 'Bật Auto Tree Support (Support cây tự động)', value: true },
        { label: 'Giữ nguyên theo profile', value: null },
      ],
      { title: 'Cài đặt Support', ignoreFocusOut: true },
    );
    if (!supPick) return null;
    enableSupport = supPick.value;

    const infillInput = await vscode.window.showInputBox({
      title: 'Mật độ Infill (%) — để trống để giữ theo profile',
      placeHolder: 'Ví dụ: 15, 25, 40, 100 (để trống = mặc định profile)',
      ignoreFocusOut: true,
      validateInput: (v) => {
        const s = String(v || '').trim();
        if (!s) return undefined;
        const n = Number(s);
        return Number.isFinite(n) && n >= 0 && n <= 100 ? undefined : 'Nhập số từ 0 đến 100';
      },
    });
    if (infillInput === undefined) return null;
    if (infillInput.trim() !== '') infillPercent = Number(infillInput.trim());

    const orientPick = await vscode.window.showQuickPick(
      [
        { label: 'Giữ nguyên hướng đặt mô hình (Mặc định)', value: false },
        { label: 'Tự động xoay tối ưu mặt đáy (--orient 1)', value: true },
      ],
      { title: 'Hướng đặt mô hình trên bàn in', ignoreFocusOut: true },
    );
    if (!orientPick) return null;
    orient = orientPick.value;
  }

  // Output path beside input file: <name>.gcode.3mf
  const baseNoExt = path.basename(inputPath).replace(/\.(stl|gcode\.3mf|3mf)$/i, '');
  const outputPath = path.join(path.dirname(inputPath), `${baseNoExt}.gcode.3mf`);

  // Match live loaded spool color (from printer vt_tray / matching AMS tray / BambuStudio.conf)
  let detectedFilamentColor = '';
  if (snap && Array.isArray(snap.amsTrays) && snap.amsTrays.length > 0) {
    const matchingTray = snap.amsTrays.find(
      (t) => t.type && filaPick.name.toLowerCase().includes(String(t.type).toLowerCase()),
    ) || snap.amsTrays[0];
    if (matchingTray && matchingTray.color) detectedFilamentColor = matchingTray.color;
  } else if (snap && snap.filament && snap.filament.color) {
    detectedFilamentColor = snap.filament.color;
  } else if (studioPresets && studioPresets.filamentColor) {
    detectedFilamentColor = studioPresets.filamentColor;
  }

  let sliceResult;
  try {
    sliceResult = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Đang slice ${path.basename(inputPath)} bằng ${slicer.displayName}...`,
        cancellable: false,
      },
      async () => sliceModelFile({
        slicer,
        inputPath,
        outputPath,
        machineLeaf: profiles.machine,
        processLeaf: procPick.name,
        filamentLeaf: filaPick.name,
        filamentColor: detectedFilamentColor,
        bedTypeName: bedOption.slicerName,
        nozzleType,
        nozzleVolumeType,
        enableSupport,
        infillPercent,
        arrange: true,
        orient,
      }),
    );
  } catch (err) {
    void vscode.window.showErrorMessage(`Slice thất bại: ${err.message}`);
    return null;
  }

  if (context.globalState) {
    void context.globalState.update(STATE_LAST_PROCESS, procPick.name);
    void context.globalState.update(STATE_LAST_FILAMENT, filaPick.name);
    void context.globalState.update(STATE_LAST_BED, bedOption.id);
  }

  const summary = formatSliceSummary(sliceResult.inspection);

  if (autoProceedToPrint) {
    await runPrintFlow(sliceResult.outputPath, context, client, { preInspected: sliceResult.inspection, bedId: bedOption.id });
    return sliceResult.outputPath;
  }

  const action = await vscode.window.showInformationMessage(
    `Slice xong ${path.basename(sliceResult.outputPath)} — ${summary}`,
    'Gửi in ngay',
    'Xem 3D',
    `Mở trong ${slicer.displayName}`,
    'Hiện trong thư mục',
  );

  if (action === 'Gửi in ngay') {
    await runPrintFlow(sliceResult.outputPath, context, client, { preInspected: sliceResult.inspection, bedId: bedOption.id });
  } else if (action === 'Xem 3D') {
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(sliceResult.outputPath), 'bambuPrinter.meshViewer');
  } else if (action === `Mở trong ${slicer.displayName}`) {
    openFileInSlicerGui(slicer, sliceResult.outputPath);
  } else if (action === 'Hiện trong thư mục') {
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(sliceResult.outputPath));
  }

  return sliceResult.outputPath;
}

/**
 * Interactive Print flow for a sliced .3mf / .gcode.3mf file with preflight inspection & safety confirmation.
 */
async function runPrintFlow(uriArg, context, client, opts = {}) {
  const filePath = await resolveTargetFilePath(uriArg, true);
  if (!filePath) return false;

  // If .stl or unsliced .3mf, redirect to Slice & Print
  if (/\.stl$/i.test(filePath)) {
    await runSliceFlow(filePath, context, client, { autoProceedToPrint: true });
    return true;
  }

  let inspection = opts.preInspected || null;
  if (!inspection) {
    try {
      inspection = inspect3mfFile(filePath);
    } catch (err) {
      void vscode.window.showErrorMessage(`Không đọc được file .3mf: ${err.message}`);
      return false;
    }
  }

  if (!inspection.isSliced) {
    const choice = await vscode.window.showWarningMessage(
      `File ${path.basename(filePath)} chưa được slice (không có G-code). Bạn muốn slice ngay bây giờ không?`,
      'Slice & In ngay',
      'Hủy',
    );
    if (choice === 'Slice & In ngay') {
      await runSliceFlow(filePath, context, client, { autoProceedToPrint: true });
    }
    return false;
  }

  const snap = client ? client.getSnapshot() : null;
  const slicer = discoverSlicer(String(vscode.workspace.getConfiguration('bambuStatus').get('slicerPath', '') || '').trim());
  const summary = formatSliceSummary(inspection);
  const fileName = path.basename(filePath);

  // Pick plate if multi-plate
  let plateInternalPath = inspection.primaryPlate || 'Metadata/plate_1.gcode';
  if (inspection.plates && inspection.plates.length > 1) {
    const platePick = await vscode.window.showQuickPick(
      inspection.plates.map((p) => ({ label: `Plate ${p.index}`, description: p.path, path: p.path })),
      { title: `Chọn Plate cần in (${fileName})`, ignoreFocusOut: true },
    );
    if (!platePick) return false;
    plateInternalPath = platePick.path;
  }

  // Choose print method
  const canLan = Boolean(client && client.hasLanConfig());
  const hasBambuConnect = isBambuConnectInstalled();
  const activeViaCloud = Boolean(client && client.activeTransport === 'cloud');
  const methods = [];
  if (canLan) {
    methods.push(
      {
        label: `$(rocket) Gửi & Bắt đầu in trực tiếp (FTPS + MQTT ${activeViaCloud ? 'Cloud' : 'LAN'})`,
        description: `${client.config.host} · upload SD + gửi lệnh in qua ${activeViaCloud ? 'Bambu Cloud' : 'LAN'}`,
        detail: `${fileName} — ${summary}`,
        action: 'lan_print',
      },
      {
        label: '$(cloud-upload) Chỉ upload lên thẻ nhớ SD máy in (FTPS)',
        description: 'Bấm In trên màn hình cảm ứng máy in (không cần Developer Mode)',
        detail: `${fileName} — ${summary}`,
        action: 'lan_upload',
      },
    );
  }
  if (hasBambuConnect) {
    methods.push({
      label: '$(send) Gửi sang Bambu Connect (Chính chủ — giữ Bambu Handy/Cloud)',
      description: 'Mở thẳng hộp thoại gửi in nhẹ của Bambu Connect, không cần Developer Mode',
      detail: `${fileName} — ${summary}`,
      action: 'bambu_connect',
    });
  }
  if (slicer) {
    methods.push({
      label: `$(window) Mở trong ${slicer.displayName} để kiểm tra & bấm In`,
      description: 'Hoạt động cả qua Bambu Cloud / không cần Developer Mode',
      detail: `${fileName} — ${summary}`,
      action: 'open_slicer',
    });
  }

  if (methods.length === 0) {
    void vscode.window.showErrorMessage('Chưa cấu hình LAN máy in và không tìm thấy Bambu Studio/OrcaSlicer.');
    return false;
  }

  const methodPick = await vscode.window.showQuickPick(methods, {
    title: `Gửi in — ${fileName}`,
    placeHolder: summary,
    ignoreFocusOut: true,
  });
  if (!methodPick) return false;

  if (methodPick.action === 'open_slicer') {
    openFileInSlicerGui(slicer, filePath);
    return true;
  }
  if (methodPick.action === 'bambu_connect') {
    await openFileInBambuConnect(filePath);
    return true;
  }

  const target = resolveRemotePrintTarget(client.config.model, client.config.serial, filePath);

  // Upload-only path
  if (methodPick.action === 'lan_upload') {
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Đang upload ${target.remoteFileName} lên ${client.config.host}...`,
          cancellable: false,
        },
        async (progress) => {
          let lastPct = 0;
          await uploadFileFtps({
            host: client.config.host,
            token: client.config.token,
            localPath: filePath,
            remotePath: target.remoteUploadPath,
            onProgress: (sent, total) => {
              const pct = total > 0 ? Math.round((sent / total) * 100) : 0;
              if (pct > lastPct) {
                progress.report({ increment: pct - lastPct, message: `${pct}%` });
                lastPct = pct;
              }
            },
          });
        },
      );
      void vscode.window.showInformationMessage(
        `Đã upload ${target.remoteFileName} lên thẻ nhớ SD (${target.remoteUploadPath}). Bạn có thể bấm In trực tiếp trên màn hình máy in!`,
      );
      return true;
    } catch (err) {
      void vscode.window.showErrorMessage(`Upload thất bại: ${err.message}`);
      return false;
    }
  }

  // --- Direct LAN FTPS + MQTT Print (with Safety Guardrails!) ---
  if (snap && snap.connected && ['RUNNING', 'PREPARE', 'PAUSE'].includes(snap.state)) {
    void vscode.window.showWarningMessage(
      `Máy in Bambu Lab ${snap.model} hiện đang bận (${snap.state}: ${snap.filename || 'đang chạy'}). Không thể gửi lệnh in mới khi máy chưa xong!`,
    );
    return false;
  }

  // Choose filament source (External Spool vs AMS trays if detected)
  let useAms = false;
  let amsSlot = 0;
  if (snap && Array.isArray(snap.amsTrays) && snap.amsTrays.length > 0) {
    const trayItems = [
      ...snap.amsTrays.map((t) => ({
        label: `$(package) AMS Khay #${t.slot} — ${t.type}`,
        description: t.remain !== null ? `Còn ${t.remain}%` : '',
        useAms: true,
        slot: t.slot - 1,
      })),
      { label: '$(circle-outline) Cuộn ngoài (External Spool)', useAms: false, slot: 254 },
    ];
    const trayPick = await vscode.window.showQuickPick(trayItems, {
      title: 'Chọn nguồn sợi nhựa cho bản in',
      ignoreFocusOut: true,
    });
    if (!trayPick) return false;
    useAms = trayPick.useAms;
    amsSlot = trayPick.slot;
  }

  // Calibration options
  const caliPicks = await vscode.window.showQuickPick(
    [
      { label: 'Cân bằng bàn in tự động (Bed Leveling)', key: 'bedLeveling', picked: true },
      { label: 'Hiệu chỉnh lưu lượng nhựa (Flow Calibration)', key: 'flowCali', picked: true },
      { label: 'Quay video Timelapse', key: 'timelapse', picked: false },
    ],
    {
      title: 'Tuỳ chọn trước khi in (chọn hoặc nhấn Enter để giữ mặc định)',
      canPickMany: true,
      ignoreFocusOut: true,
    },
  );
  if (!caliPicks) return false;
  const caliSet = new Set(caliPicks.map((p) => p.key));

  // MANDATORY MODAL SAFETY CONFIRMATION before sending a physical print command
  const bedId = opts.bedId ||
    BED_TYPE_OPTIONS.find((b) => b.slicerName.toLowerCase() === String(inspection.bedType || '').toLowerCase())?.id ||
    String(vscode.workspace.getConfiguration('bambuStatus').get('bedType', 'textured_plate'));

  const confirmDetail = [
    `Máy in: Bambu Lab ${formatModelLabel(client.config.model)} (${client.config.host})`,
    `File: ${target.remoteFileName} (${plateInternalPath})`,
    `Thông số: ${summary}`,
    `Đầu phun / Bàn in: ${inspection.nozzleDiameter || '0.4'}mm · ${inspection.bedType || bedId}`,
    `Nguồn nhựa: ${useAms ? `AMS Khay #${amsSlot + 1}` : 'Cuộn ngoài (External Spool)'}`,
    `Hiệu chỉnh: Bed Leveling=${caliSet.has('bedLeveling') ? 'Bật' : 'Tắt'}, Flow Cali=${caliSet.has('flowCali') ? 'Bật' : 'Tắt'}, Timelapse=${caliSet.has('timelapse') ? 'Bật' : 'Tắt'}`,
    '',
    'Hãy đảm bảo bàn in đang sạch, đúng tấm bàn in và đã nạp đúng loại nhựa trước khi bắt đầu.',
  ].join('\n');

  const confirmed = await vscode.window.showWarningMessage(
    `Xác nhận gửi lệnh IN trực tiếp lên Bambu Lab ${formatModelLabel(client.config.model)}?`,
    { modal: true, detail: confirmDetail },
    'Bắt đầu in ngay',
  );
  if (confirmed !== 'Bắt đầu in ngay') return false;

  // Step A: Upload via Implicit FTPS (port 990)
  try {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Đang gửi ${target.remoteFileName} lên ${client.config.host}...`,
        cancellable: false,
      },
      async (progress) => {
        let lastPct = 0;
        await uploadFileFtps({
          host: client.config.host,
          token: client.config.token,
          localPath: filePath,
          remotePath: target.remoteUploadPath,
          onProgress: (sent, total) => {
            const pct = total > 0 ? Math.round((sent / total) * 100) : 0;
            if (pct > lastPct) {
              progress.report({ increment: pct - lastPct, message: `${pct}%` });
              lastPct = pct;
            }
          },
        });
      },
    );
  } catch (err) {
    void vscode.window.showErrorMessage(`Không gửi được file lên máy in (FTPS): ${err.message}`);
    return false;
  }

  // Step B: Dispatch MQTT project_file command (works over active LAN or Bambu Cloud MQTT)
  if (!client.connected) {
    void vscode.window.showWarningMessage(
      `File đã upload lên SD (${target.remoteUploadPath}), nhưng kết nối MQTT chưa sẵn sàng. Bạn có thể bấm In trực tiếp trên màn hình máy in.`,
    );
    return false;
  }

  const cmd = buildProjectFileCommand({
    target,
    plateInternalPath,
    md5: inspection.md5 || '',
    bedType: bedId,
    bedLeveling: caliSet.has('bedLeveling'),
    flowCali: caliSet.has('flowCali'),
    timelapse: caliSet.has('timelapse'),
    useAms,
    amsSlot,
  });

  try {
    client.publishCommand(cmd);
  } catch (err) {
    void vscode.window.showErrorMessage(`File đã upload lên SD nhưng gửi lệnh MQTT thất bại: ${err.message}`);
    return false;
  }

  // Monitor up to 10s for print start vs HMS 0500-0500-0001-0007 auth rejection
  const viaLabel = client.activeTransport === 'cloud' ? 'Bambu Cloud' : 'LAN';
  const outcome = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Đang chờ máy in Bambu Lab ${formatModelLabel(client.config.model)} nhận lệnh in (${viaLabel})...`,
      cancellable: false,
    },
    () => new Promise((resolve) => {
      const done = (res) => {
        clearTimeout(timer);
        client.off('update', onUpdate);
        resolve(res);
      };
      const onUpdate = (s) => {
        if (hasAuthControlRejection(s.hms)) {
          done({ status: 'auth_rejected' });
        } else if (s.state === 'RUNNING' || s.state === 'PREPARE') {
          done({ status: 'started' });
        }
      };
      client.on('update', onUpdate);
      const timer = setTimeout(() => done({ status: 'sent' }), 10000);
    }),
  );

  if (outcome.status === 'started') {
    void vscode.window.showInformationMessage(
      `Máy in đã nhận lệnh (${viaLabel}) và bắt đầu in: ${target.remoteFileName}!`,
    );
    return true;
  }

  if (outcome.status === 'auth_rejected') {
    const btns = [];
    if (hasBambuConnect) btns.push('Mở bằng Bambu Connect');
    else btns.push('Tải Bambu Connect');
    if (slicer) btns.push(`Mở trong ${slicer.displayName}`);
    btns.push('Xoá cảnh báo HMS');
    const pick = await vscode.window.showWarningMessage(
      `Firmware máy in từ chối lệnh in MQTT từ bên thứ 3 (HMS 0500-0500-0001-0007). File "${target.remoteFileName}" ĐÃ upload sẵn vào thẻ nhớ SD — bạn có thể bấm In trên màn hình máy in hoặc gửi qua Bambu Connect / Bambu Studio.`,
      ...btns,
    );
    if (pick === 'Mở bằng Bambu Connect') {
      await openFileInBambuConnect(filePath);
    } else if (pick === 'Tải Bambu Connect') {
      await vscode.env.openExternal(vscode.Uri.parse(BAMBU_CONNECT_DOCS_URL));
    } else if (pick === 'Xoá cảnh báo HMS') {
      await runClearHms(client);
    } else if (pick && slicer) {
      openFileInSlicerGui(slicer, filePath);
    }
    return false;
  }

  void vscode.window.showInformationMessage(
    `Đã upload và gửi lệnh in "${target.remoteFileName}" qua ${viaLabel}. Theo dõi tiến độ trực tiếp trên thanh Status Bar!`,
  );
  return true;
}

async function runOpenInSlicer(uriArg) {
  const filePath = await resolveTargetFilePath(uriArg, true);
  if (!filePath) return;
  const slicer = getSlicerOrNotify();
  if (!slicer) return;
  openFileInSlicerGui(slicer, filePath);
}

/**
 * Safe pause / resume / stop print commands with modal confirmation for Pause/Stop.
 */
async function runPrinterControl(action, client) {
  if (!client || !client.connected) {
    void vscode.window.showErrorMessage('Máy in chưa kết nối.');
    return;
  }
  const snap = client.getSnapshot();
  if (action === 'stop') {
    const ok = await vscode.window.showWarningMessage(
      `HỦY bản in đang chạy trên Bambu Lab ${snap.model}?`,
      { modal: true, detail: `File: ${snap.filename || '(không rõ)'} (${snap.percent ?? '--'}%). Không thể tiếp tục sau khi hủy!` },
      'Xác nhận hủy in',
    );
    if (ok !== 'Xác nhận hủy in') return;
  } else if (action === 'pause') {
    const ok = await vscode.window.showWarningMessage(
      `Tạm dừng bản in trên Bambu Lab ${snap.model}?`,
      { modal: true, detail: `File: ${snap.filename || '(không rõ)'} (${snap.percent ?? '--'}%)` },
      'Tạm dừng',
    );
    if (ok !== 'Tạm dừng') return;
  }

  try {
    client.publishCommand({ print: { sequence_id: '0', command: action, param: '' } });
    const labels = { pause: 'Tạm dừng', resume: 'Tiếp tục', stop: 'Hủy in' };
    void vscode.window.showInformationMessage(`Đã gửi lệnh "${labels[action] || action}" tới Bambu Lab ${snap.model}.`);
  } catch (err) {
    void vscode.window.showErrorMessage(`Không gửi được lệnh: ${err.message}`);
  }
}

async function runClearHms(client) {
  if (!client || !client.connected) {
    void vscode.window.showErrorMessage('Máy in chưa kết nối.');
    return;
  }
  try {
    client.publishCommand({ print: { sequence_id: '0', command: 'clean_print_error' } });
    client.requestPushAll();
    void vscode.window.showInformationMessage('Đã gửi lệnh xoá cảnh báo HMS (clean_print_error) tới máy in.');
  } catch (err) {
    void vscode.window.showErrorMessage(`Không xoá được cảnh báo HMS: ${err.message}`);
  }
}

module.exports = {
  BAMBU_CONNECT_DOCS_URL,
  detectBambuConnect,
  isBambuConnectInstalled,
  openFileInBambuConnect,
  runSliceFlow,
  runPrintFlow,
  runOpenInSlicer,
  runPrinterControl,
  runClearHms,
};
