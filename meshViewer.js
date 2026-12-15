'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { inspect3mfFile } = require('./bambuSlicer');

const VIEW_TYPE = 'bambuPrinter.meshViewer';
const MESH_EXT_RE = /\.(stl|3mf|obj|ply|glb|gltf)$/i;
const PRINTABLE_EXT_RE = /\.(stl|3mf)$/i;

function isMeshUri(uri) {
  if (!uri) return false;
  const p = uri.fsPath || uri.path || '';
  return MESH_EXT_RE.test(p);
}

function getThemeKind() {
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight
    ? 'light'
    : 'dark';
}

function summarizePrinterForWebview(snap) {
  if (!snap) {
    return { dot: 'gray', text: 'Bambu...', tooltip: 'Đang kết nối máy in' };
  }
  if (!snap.configured) {
    return { dot: 'amber', text: 'Cài đặt máy in', tooltip: 'Click để mở Setup Wizard' };
  }
  const model = snap.model || 'Bambu';
  const n = snap.nozzle && snap.nozzle.actual !== null ? `${Math.round(snap.nozzle.actual)}°` : '--';
  const b = snap.bed && snap.bed.actual !== null ? `${Math.round(snap.bed.actual)}°` : '--';
  const cloudPrefix = snap.transport === 'cloud' ? '☁ ' : '';

  if (!snap.connected) {
    return { dot: 'gray', text: `${model} · Offline`, tooltip: snap.error || 'Máy in Offline' };
  }
  if (snap.printError || snap.state === 'FAILED') {
    return { dot: 'red', text: `${cloudPrefix}${model} · Lỗi`, tooltip: 'Máy in báo lỗi — click xem chi tiết' };
  }
  if (snap.state === 'RUNNING' || snap.state === 'PREPARE') {
    const pct = snap.percent !== null ? `${snap.percent}%` : 'Đang in';
    const rem = snap.remainingMin ? ` ${snap.remainingMin}p` : '';
    return {
      dot: 'blue',
      text: `${cloudPrefix}${model} · ${pct}${rem} · ${n}/${b}`,
      tooltip: `${snap.filename || 'Đang in'} — click xem chi tiết`,
    };
  }
  if (snap.state === 'PAUSE') {
    return { dot: 'amber', text: `${cloudPrefix}${model} · Tạm dừng`, tooltip: 'Bản in đang tạm dừng' };
  }
  if (snap.state === 'FINISH') {
    return { dot: 'green', text: `${cloudPrefix}${model} · Xong ${n}/${b}`, tooltip: 'Đã in xong — sẵn sàng in mới' };
  }
  return { dot: 'green', text: `${cloudPrefix}${model} · Rảnh ${n}/${b}`, tooltip: 'Máy in sẵn sàng' };
}

function buildInjectedHead(cspSource) {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src ${cspSource} data: blob:;" />`;
  const apiShim = `<script>
(function () {
  if (typeof window.acquireVsCodeApi === 'function') {
    var _orig = window.acquireVsCodeApi;
    var _api = null;
    window.acquireVsCodeApi = function () {
      if (!_api) _api = _orig();
      window.__bambuVscodeApi = _api;
      return _api;
    };
  }
})();
</script>`;
  const styles = `<style>
.bambu-action-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 4px;
}
.bambu-btn-print {
  background: #00ae42 !important;
  border-color: #00993a !important;
  color: #ffffff !important;
  font-weight: 600 !important;
}
.bambu-btn-print:hover {
  background: #00c44b !important;
  border-color: #00ae42 !important;
}
.bambu-live-pill {
  font-size: 11px !important;
  gap: 6px !important;
  max-width: 230px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bambu-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
  flex-shrink: 0;
  background: #888;
}
.bambu-dot.green { background: #22c55e; box-shadow: 0 0 6px rgba(34, 197, 94, 0.7); }
.bambu-dot.blue  { background: #3b82f6; box-shadow: 0 0 6px rgba(59, 130, 246, 0.7); }
.bambu-dot.amber { background: #f59e0b; box-shadow: 0 0 6px rgba(245, 158, 11, 0.7); }
.bambu-dot.red   { background: #ef4444; box-shadow: 0 0 6px rgba(239, 68, 68, 0.8); }
.bambu-dot.gray  { background: #6b7280; }
</style>`;
  return `${cspMeta}\n${apiShim}\n${styles}`;
}

function buildInjectedBridgeScript() {
  return `<script>
(function () {
  function postToHost(msg) {
    var api = window.__bambuVscodeApi;
    if (!api && typeof window.acquireVsCodeApi === 'function') {
      try { api = window.acquireVsCodeApi(); } catch (_) {}
    }
    if (api) api.postMessage(msg);
  }

  function mountBambuToolbar() {
    var toolbar = document.getElementById('toolbar');
    if (!toolbar || document.getElementById('bambu-action-group')) return;

    var group = document.createElement('div');
    group.id = 'bambu-action-group';
    group.className = 'toolbar-group bambu-action-group';

    group.innerHTML =
      '<div class="divider"></div>' +
      '<button id="bambu-btn-slice" class="btn hidden" title="Slice file thành .gcode.3mf bằng Bambu Studio / OrcaSlicer">' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>' +
        '<span>Slice</span>' +
      '</button>' +
      '<button id="bambu-btn-print" class="btn bambu-btn-print hidden" title="Slice & Gửi in tới máy Bambu Lab">' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/></svg>' +
        '<span id="bambu-btn-print-label">Slice &amp; In</span>' +
      '</button>' +
      '<button id="bambu-btn-studio" class="btn icon-btn hidden" title="Mở file này trong Bambu Studio / OrcaSlicer">' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>' +
      '</button>' +
      '<button id="bambu-live-pill" class="btn bambu-live-pill" title="Trạng thái máy in Bambu Lab (click để mở chi tiết)">' +
        '<span id="bambu-dot" class="bambu-dot gray"></span>' +
        '<span id="bambu-live-text">Bambu...</span>' +
      '</button>';

    toolbar.appendChild(group);

    var isSliced3mf = false;
    var btnSlice = document.getElementById('bambu-btn-slice');
    var btnPrint = document.getElementById('bambu-btn-print');
    var btnPrintLabel = document.getElementById('bambu-btn-print-label');
    var btnStudio = document.getElementById('bambu-btn-studio');
    var btnLive = document.getElementById('bambu-live-pill');
    var dotEl = document.getElementById('bambu-dot');
    var liveTextEl = document.getElementById('bambu-live-text');

    btnSlice.addEventListener('click', function () {
      postToHost({ type: 'bambuAction', action: 'slice' });
    });
    btnPrint.addEventListener('click', function () {
      postToHost({ type: 'bambuAction', action: isSliced3mf ? 'print' : 'sliceAndPrint' });
    });
    btnStudio.addEventListener('click', function () {
      postToHost({ type: 'bambuAction', action: 'openInSlicer' });
    });
    btnLive.addEventListener('click', function () {
      postToHost({ type: 'bambuAction', action: 'showStatus' });
    });

    window.addEventListener('message', function (ev) {
      var msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'bambuInit') {
        isSliced3mf = Boolean(msg.isSliced3mf);
        if (msg.isPrintable) {
          btnSlice.classList.remove('hidden');
          btnPrint.classList.remove('hidden');
          btnStudio.classList.remove('hidden');
          btnPrintLabel.textContent = isSliced3mf ? 'Gửi In' : 'Slice & In';
          btnPrint.title = isSliced3mf
            ? 'Gửi file .3mf đã slice này lên máy in Bambu Lab'
            : 'Slice file này và gửi in ngay tới máy Bambu Lab';
        }
      } else if (msg.type === 'bambuPrinterStatus' && msg.status) {
        dotEl.className = 'bambu-dot ' + (msg.status.dot || 'gray');
        liveTextEl.textContent = msg.status.text || 'Bambu...';
        btnLive.title = msg.status.tooltip || 'Trạng thái máy in Bambu Lab';
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountBambuToolbar);
  } else {
    mountBambuToolbar();
  }
})();
</script>`;
}

class BambuMeshEditorProvider {
  constructor(context, getLatestSnapshot) {
    this.context = context;
    this.getLatestSnapshot = getLatestSnapshot;
    this.activeWebviews = new Set();
  }

  broadcastPrinterStatus(snap) {
    if (this.activeWebviews.size === 0) return;
    const status = summarizePrinterForWebview(snap);
    for (const wv of this.activeWebviews) {
      try {
        void wv.postMessage({ type: 'bambuPrinterStatus', status });
      } catch {
        // Ignore disposed webviews
      }
    }
  }

  openCustomDocument(uri) {
    return { uri, dispose: () => {} };
  }

  async resolveCustomEditor(document, webviewPanel) {
    const webview = webviewPanel.webview;
    const localRoots = [this.context.extensionUri];
    if (document.uri.scheme === 'file') {
      localRoots.push(vscode.Uri.file(path.dirname(document.uri.fsPath)));
    }

    webview.options = {
      enableScripts: true,
      localResourceRoots: localRoots,
    };

    const htmlPath = path.join(this.context.extensionPath, 'media', 'app.html');
    const rawHtml = fs.readFileSync(htmlPath, 'utf8');
    const injectedHead = buildInjectedHead(webview.cspSource);
    const injectedBridge = buildInjectedBridgeScript();

    let finalHtml = rawHtml.replace('<head>', `<head>\n${injectedHead}`);
    const bodyCloseIdx = finalHtml.lastIndexOf('</body>');
    if (bodyCloseIdx >= 0) {
      finalHtml = `${finalHtml.slice(0, bodyCloseIdx)}\n${injectedBridge}\n${finalHtml.slice(bodyCloseIdx)}`;
    } else {
      finalHtml += `\n${injectedBridge}`;
    }
    webview.html = finalHtml;

    this.activeWebviews.add(webview);

    const filePath = document.uri.fsPath || document.uri.path;
    const fileName = path.basename(filePath);
    const isPrintable = document.uri.scheme === 'file' && PRINTABLE_EXT_RE.test(filePath);

    const detectIsSliced = () => {
      if (!isPrintable || !/\.3mf$/i.test(filePath)) return false;
      try {
        return Boolean(inspect3mfFile(filePath).isSliced);
      } catch {
        return false;
      }
    };

    const sendBambuState = () => {
      void webview.postMessage({
        type: 'bambuInit',
        isPrintable,
        isSliced3mf: detectIsSliced(),
      });
      const snap = typeof this.getLatestSnapshot === 'function' ? this.getLatestSnapshot() : null;
      void webview.postMessage({
        type: 'bambuPrinterStatus',
        status: summarizePrinterForWebview(snap),
      });
    };

    const sendFile = async (forceBytes = false) => {
      try {
        if (!forceBytes && document.uri.scheme === 'file') {
          let fileSize;
          try {
            fileSize = fs.statSync(document.uri.fsPath).size;
          } catch {
            fileSize = undefined;
          }
          const webviewUri = webview.asWebviewUri(document.uri).toString();
          await webview.postMessage({
            type: 'loadFile',
            fileName,
            fileUrl: webviewUri,
            fileSize,
            theme: getThemeKind(),
          });
        } else {
          const bytes = await vscode.workspace.fs.readFile(document.uri);
          await webview.postMessage({
            type: 'loadFile',
            fileName,
            bytes,
            fileSize: bytes.byteLength,
            theme: getThemeKind(),
          });
        }
        sendBambuState();
      } catch (err) {
        void vscode.window.showErrorMessage(
          `3D Mesh Viewer không mở được ${fileName}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    };

    const disposables = [];

    disposables.push(
      webview.onDidReceiveMessage((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          void sendFile(false);
        } else if (msg.type === 'requestBytes') {
          void sendFile(true);
        } else if (msg.type === 'bambuAction') {
          if (msg.action === 'slice') {
            void vscode.commands.executeCommand('bambuStatus.sliceFile', document.uri);
          } else if (msg.action === 'sliceAndPrint') {
            void vscode.commands.executeCommand('bambuStatus.sliceAndPrint', document.uri);
          } else if (msg.action === 'print') {
            void vscode.commands.executeCommand('bambuStatus.printFile', document.uri);
          } else if (msg.action === 'openInSlicer') {
            void vscode.commands.executeCommand('bambuStatus.openInSlicer', document.uri);
          } else if (msg.action === 'showStatus') {
            void vscode.commands.executeCommand('bambuStatus.showDetails');
          }
        }
      }),
    );

    disposables.push(
      vscode.window.onDidChangeActiveColorTheme(() => {
        void webview.postMessage({ type: 'theme', theme: getThemeKind() });
      }),
    );

    if (document.uri.scheme === 'file') {
      const pattern = new vscode.RelativePattern(
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        path.basename(document.uri.fsPath),
      );
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      watcher.onDidChange(() => void sendFile(false));
      disposables.push(watcher);
    }

    webviewPanel.onDidDispose(() => {
      this.activeWebviews.delete(webview);
      for (const d of disposables) d.dispose();
    });
  }
}

function registerMeshViewer(context, getLatestSnapshot) {
  const provider = new BambuMeshEditorProvider(context, getLatestSnapshot);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
  );

  // Intercept .stl / .3mf / .obj / .ply / .glb / .gltf opened as raw text/binary tabs
  // (e.g. clicked from Chat panel or Terminal) and reopen in our integrated 3D Viewer.
  const redirecting = new Set();

  const redirectTabToMeshViewer = async (tab) => {
    const enabled = vscode.workspace.getConfiguration('bambuStatus').get('enableMeshViewer', true);
    if (!enabled) return;
    const input = tab && tab.input;
    if (!vscode.TabInputText || !(input instanceof vscode.TabInputText)) return;
    const uri = input.uri;
    if (!isMeshUri(uri)) return;

    const key = uri.toString();
    if (redirecting.has(key)) return;
    redirecting.add(key);

    try {
      const viewColumn = tab.group ? tab.group.viewColumn : vscode.ViewColumn.Active;
      await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, {
        viewColumn,
        preview: false,
      });
      await vscode.window.tabGroups.close(tab, true);
    } catch {
      // Ignore if already closed or cannot redirect
    } finally {
      setTimeout(() => redirecting.delete(key), 800);
    }
  };

  if (vscode.window.tabGroups && typeof vscode.window.tabGroups.onDidChangeTabs === 'function') {
    context.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs((event) => {
        for (const tab of event.opened || []) {
          void redirectTabToMeshViewer(tab);
        }
      }),
    );

    for (const group of vscode.window.tabGroups.all || []) {
      if (group.activeTab) {
        void redirectTabToMeshViewer(group.activeTab);
      }
    }
  }

  return provider;
}

module.exports = {
  VIEW_TYPE,
  isMeshUri,
  summarizePrinterForWebview,
  registerMeshViewer,
};
