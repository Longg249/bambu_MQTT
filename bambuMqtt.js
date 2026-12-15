'use strict';

const tls = require('node:tls');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { getCloudMqttHost, normalizeRegion } = require('./bambuCloud');

const MODEL_LABELS = {
  a1: 'A1',
  a1mini: 'A1 Mini',
  n2s: 'A1',
  n1: 'A1 Mini',
  p1p: 'P1P',
  p1s: 'P1S',
  p2s: 'P2S',
  c11: 'P1P',
  c12: 'P1S',
  x1c: 'X1C',
  x1e: 'X1E',
  c13: 'X1E',
  'bl-p001': 'X1C',
  h2d: 'H2D',
  h2dpro: 'H2D Pro',
  h2s: 'H2S',
  h2c: 'H2C',
  x2d: 'X2D',
};

const STAGE_LABELS = {
  0: 'Đang in',
  1: 'Cân bằng bàn in',
  2: 'Làm nóng bàn in',
  3: 'Quét rung cộng hưởng',
  4: 'Đổi sợi nhựa',
  5: 'Tạm dừng (M400)',
  6: 'Hết sợi nhựa',
  7: 'Làm nóng đầu phun',
  8: 'Hiệu chỉnh đùn nhựa',
  9: 'Quét bề mặt bàn in',
  10: 'Kiểm tra lớp đầu tiên',
  11: 'Nhận diện tấm bàn in',
  12: 'Hiệu chỉnh Lidar',
  13: 'Đưa đầu phun về Home',
  14: 'Lau đầu phun',
  15: 'Kiểm tra nhiệt đầu phun',
  16: 'Người dùng tạm dừng',
  17: 'Nắp đầu phun bị tuột',
  18: 'Hiệu chỉnh Micro Lidar',
  19: 'Hiệu chỉnh lưu lượng',
  20: 'Lỗi nhiệt đầu phun',
  21: 'Lỗi nhiệt bàn in',
  22: 'Rút sợi nhựa',
  23: 'Tạm dừng lỗi bước motor',
  24: 'Nạp sợi nhựa',
  25: 'Hiệu chỉnh giảm ồn motor',
  26: 'Tạm dừng lỗi nắp AMS',
  27: 'Tạm dừng lỗi cắt sợi',
  28: 'Tạm dừng lỗi đầu phun',
  29: 'Làm mát buồng in',
  30: 'Người dùng tạm dừng G-code',
  35: 'Tạm dừng lỗi đầu phun bị nghẽn',
  255: 'Rảnh',
};

const SPEED_LEVELS = {
  1: 'Im lặng (50%)',
  2: 'Chuẩn (100%)',
  3: 'Thể thao (124%)',
  4: 'Siêu tốc (166%)',
};

const MODEL_OPTIONS = [
  { code: 'a1', label: 'Bambu Lab A1' },
  { code: 'a1mini', label: 'Bambu Lab A1 Mini' },
  { code: 'p1s', label: 'Bambu Lab P1S' },
  { code: 'p1p', label: 'Bambu Lab P1P' },
  { code: 'p2s', label: 'Bambu Lab P2S' },
  { code: 'x1c', label: 'Bambu Lab X1 Carbon (X1C)' },
  { code: 'x1e', label: 'Bambu Lab X1E' },
  { code: 'h2d', label: 'Bambu Lab H2D' },
  { code: 'h2dpro', label: 'Bambu Lab H2D Pro' },
  { code: 'h2s', label: 'Bambu Lab H2S' },
  { code: 'h2c', label: 'Bambu Lab H2C' },
  { code: 'x2d', label: 'Bambu Lab X2D' },
];

const MODEL_CODE_MAP = {
  a1: 'a1',
  n2s: 'a1',
  a1mini: 'a1mini',
  'a1 mini': 'a1mini',
  n1: 'a1mini',
  p1p: 'p1p',
  c11: 'p1p',
  p1s: 'p1s',
  c12: 'p1s',
  p2s: 'p2s',
  x1c: 'x1c',
  'bl-p001': 'x1c',
  x1e: 'x1e',
  c13: 'x1e',
  h2d: 'h2d',
  o1d: 'h2d',
  h2dpro: 'h2dpro',
  o1e: 'h2dpro',
  h2s: 'h2s',
  o1s: 'h2s',
  h2c: 'h2c',
  o1c: 'h2c',
  o1c2: 'h2c',
  x2d: 'x2d',
};

function normalizeModelCode(rawModel) {
  if (!rawModel) return '';
  const key = String(rawModel).trim().toLowerCase();
  if (MODEL_CODE_MAP[key]) return MODEL_CODE_MAP[key];
  if (key.includes('a1 mini')) return 'a1mini';
  if (key.includes('a1')) return 'a1';
  if (key.includes('p1s')) return 'p1s';
  if (key.includes('p1p')) return 'p1p';
  if (key.includes('p2s')) return 'p2s';
  if (key.includes('x1c') || key.includes('x1 carbon')) return 'x1c';
  if (key.includes('x1e')) return 'x1e';
  if (key.includes('h2d pro')) return 'h2dpro';
  if (key.includes('h2d')) return 'h2d';
  if (key.includes('h2s')) return 'h2s';
  if (key.includes('h2c')) return 'h2c';
  if (key.includes('x2d')) return 'x2d';
  return key;
}

function formatModelLabel(rawModel) {
  if (!rawModel) return 'Bambu';
  const key = String(rawModel).trim().toLowerCase();
  return MODEL_LABELS[key] || String(rawModel).trim().toUpperCase();
}

function getStageLabel(stgCur) {
  if (stgCur === undefined || stgCur === null) return '';
  const n = Number(stgCur);
  if (!Number.isFinite(n)) return '';
  return STAGE_LABELS[n] || `Giai đoạn ${n}`;
}

function getSpeedLabel(spdLvl, spdMag) {
  const lvl = Number(spdLvl);
  if (SPEED_LEVELS[lvl]) {
    if (Number.isFinite(Number(spdMag)) && Number(spdMag) > 0) {
      const base = SPEED_LEVELS[lvl].replace(/\s*\(\d+%\)$/, '');
      return `${base} (${Number(spdMag)}%)`;
    }
    return SPEED_LEVELS[lvl];
  }
  if (Number.isFinite(Number(spdMag)) && Number(spdMag) > 0) {
    return `${Number(spdMag)}%`;
  }
  return '';
}

function readJsonStripMd5(filePath) {
  if (!fs.existsSync(filePath)) return null;
  let text = fs.readFileSync(filePath, 'utf8');
  text = text.replace(/^\uFEFF/, '').replace(/\r?\n# MD5 checksum.*$/s, '');
  return JSON.parse(text);
}

/**
 * Inspects local config files (mcp_config.json and BambuStudio.conf) for Setup Wizard autofill.
 * Never throws; returns structured candidates without logging tokens.
 */
function findLocalSources() {
  const result = { mcp: null, studio: [] };

  try {
    const mcpPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    if (fs.existsSync(mcpPath)) {
      const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
      const servers = mcp && mcp.mcpServers ? mcp.mcpServers : {};
      let env = null;
      if (servers['bambu-printer'] && servers['bambu-printer'].env) {
        env = servers['bambu-printer'].env;
      } else {
        for (const [name, def] of Object.entries(servers)) {
          if (/bambu/i.test(name) && def && def.env) {
            env = def.env;
            break;
          }
        }
      }
      if (env) {
        result.mcp = {
          host: String(env.PRINTER_HOST || env.BAMBU_PRINTER_HOST || '').trim(),
          serial: String(env.BAMBU_SERIAL || env.BAMBU_PRINTER_SERIAL || '').trim(),
          token: String(env.BAMBU_TOKEN || env.BAMBU_PRINTER_ACCESS_TOKEN || '').trim(),
          model: normalizeModelCode(env.BAMBU_MODEL || env.BAMBU_PRINTER_MODEL || ''),
          source: 'mcp_config.json',
        };
      }
    }
  } catch {
    // Ignore unreadable mcp_config.json
  }

  try {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const studioPath = process.platform === 'win32'
      ? path.join(appData, 'BambuStudio', 'BambuStudio.conf')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'BambuStudio', 'BambuStudio.conf')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'BambuStudio', 'BambuStudio.conf');

    const studio = readJsonStripMd5(studioPath);
    if (studio) {
      const codeMap = {
        ...(studio.user_access_code || {}),
        ...(studio.access_code || {}),
      };
      const presetModel = normalizeModelCode(studio.presets && studio.presets.machine);
      for (const [serial, code] of Object.entries(codeMap)) {
        if (!serial) continue;
        result.studio.push({
          serial: String(serial).trim(),
          token: String(code || '').trim(),
          model: presetModel,
          source: 'BambuStudio.conf',
        });
      }
    }
  } catch {
    // Ignore unreadable BambuStudio.conf
  }

  return result;
}

/**
 * Resolves printer connection details without hardcoding secrets.
 * Priority: explicit overrides > ~/.gemini/config/mcp_config.json > BambuStudio.conf
 */
function resolvePrinterConfig(overrides = {}) {
  const cfg = {
    host: String(overrides.host || '').trim(),
    serial: String(overrides.serial || '').trim(),
    token: String(overrides.token || '').trim(),
    model: String(overrides.model || '').trim(),
    printerName: String(overrides.printerName || '').trim(),
    source: 'settings',
  };

  // 1. Read ~/.gemini/config/mcp_config.json (kept in sync with bambu-printer-mcp)
  try {
    const mcpPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    if (fs.existsSync(mcpPath)) {
      const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
      const servers = mcp && mcp.mcpServers ? mcp.mcpServers : {};
      let env = null;
      if (servers['bambu-printer'] && servers['bambu-printer'].env) {
        env = servers['bambu-printer'].env;
      } else {
        for (const [name, def] of Object.entries(servers)) {
          if (/bambu/i.test(name) && def && def.env) {
            env = def.env;
            break;
          }
        }
      }
      if (env) {
        if (!cfg.host) cfg.host = String(env.PRINTER_HOST || env.BAMBU_PRINTER_HOST || '').trim();
        if (!cfg.serial) cfg.serial = String(env.BAMBU_SERIAL || env.BAMBU_PRINTER_SERIAL || '').trim();
        if (!cfg.token) cfg.token = String(env.BAMBU_TOKEN || env.BAMBU_PRINTER_ACCESS_TOKEN || '').trim();
        if (!cfg.model) cfg.model = String(env.BAMBU_MODEL || env.BAMBU_PRINTER_MODEL || '').trim();
        cfg.source = 'mcp_config.json';
      }
    }
  } catch {
    // Ignore unreadable mcp_config.json and fall through
  }

  // 2. Fallback to local BambuStudio.conf for serial / access_code / model
  if (!cfg.serial || !cfg.token || !cfg.model) {
    try {
      const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      const studioPath = process.platform === 'win32'
        ? path.join(appData, 'BambuStudio', 'BambuStudio.conf')
        : process.platform === 'darwin'
          ? path.join(os.homedir(), 'Library', 'Application Support', 'BambuStudio', 'BambuStudio.conf')
          : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'BambuStudio', 'BambuStudio.conf');

      const studio = readJsonStripMd5(studioPath);
      if (studio) {
        const codeMap = studio.access_code || studio.user_access_code || {};
        const serials = Object.keys(codeMap);
        if (!cfg.serial && serials.length > 0) {
          cfg.serial = serials[0];
        }
        if (!cfg.token && cfg.serial && codeMap[cfg.serial]) {
          cfg.token = String(codeMap[cfg.serial]).trim();
        }
        if (!cfg.model && studio.presets && studio.presets.machine) {
          const m = String(studio.presets.machine).toLowerCase();
          if (m.includes('a1 mini')) cfg.model = 'a1mini';
          else if (m.includes('a1')) cfg.model = 'a1';
          else if (m.includes('p1s')) cfg.model = 'p1s';
          else if (m.includes('p1p')) cfg.model = 'p1p';
          else if (m.includes('x1c') || m.includes('x1 carbon')) cfg.model = 'x1c';
          else if (m.includes('x1e')) cfg.model = 'x1e';
          else if (m.includes('h2d pro')) cfg.model = 'h2dpro';
          else if (m.includes('h2d')) cfg.model = 'h2d';
          else if (m.includes('h2s')) cfg.model = 'h2s';
          else if (m.includes('h2c')) cfg.model = 'h2c';
        }
      }
    } catch {
      // Ignore unreadable BambuStudio.conf
    }
  }

  return cfg;
}

/**
 * Listens briefly for Bambu Lab SSDP LAN broadcasts on UDP 2021 / 1990.
 * Never throws; returns array of discovered printers.
 */
function discoverPrintersSsdp(targetSerial = '', timeoutMs = 3500) {
  return new Promise((resolve) => {
    const ifaces = os.networkInterfaces();
    const ipv4s = [];
    for (const addrs of Object.values(ifaces)) {
      for (const a of addrs || []) {
        if (a && a.family === 'IPv4' && !a.internal) {
          ipv4s.push(a.address);
        }
      }
    }

    const found = new Map();
    const sockets = [];
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      for (const s of sockets) {
        try { s.close(); } catch { /* noop */ }
      }
      resolve([...found.values()]);
    };

    const timer = setTimeout(finish, timeoutMs);

    for (const port of [2021, 1990]) {
      let sock;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch {
        continue;
      }
      sock.on('error', () => { /* ignore bind conflicts */ });
      sock.on('message', (msg, rinfo) => {
        const text = msg.toString('utf8');
        if (!/bambu/i.test(text)) return;
        const get = (k) => {
          const m = text.match(new RegExp(`^${k}:\\s*(.+)$`, 'mi'));
          return m ? m[1].trim() : '';
        };
        const usn = get('USN') || rinfo.address;
        const entry = {
          host: get('Location') || rinfo.address,
          serial: usn,
          model: get('DevModel.bambu.com'),
          name: get('DevName.bambu.com'),
          version: get('DevVersion.bambu.com'),
          bind: get('DevBind.bambu.com'),
        };
        found.set(usn, entry);
        if (targetSerial && usn === targetSerial) {
          clearTimeout(timer);
          finish();
        }
      });
      try {
        sock.bind(port, () => {
          for (const addr of ipv4s) {
            try { sock.addMembership('239.255.255.250', addr); } catch { /* noop */ }
          }
        });
        sockets.push(sock);
      } catch {
        try { sock.close(); } catch { /* noop */ }
      }
    }
  });
}

// --- Minimal MQTT 3.1.1 packet codec (zero external dependencies) ---

function encodeRemainingLength(len) {
  const bytes = [];
  let x = len;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    bytes.push(encodedByte);
  } while (x > 0);
  return Buffer.from(bytes);
}

function encodeUtf8String(str) {
  const buf = Buffer.from(String(str), 'utf8');
  const len = Buffer.allocUnsafe(2);
  len.writeUInt16BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}

function buildConnectPacket(clientId, username, password, keepAliveSec = 30) {
  const varHeader = Buffer.concat([
    encodeUtf8String('MQTT'),
    Buffer.from([0x04, 0xc2, (keepAliveSec >> 8) & 0xff, keepAliveSec & 0xff]),
  ]);
  const payload = Buffer.concat([
    encodeUtf8String(clientId),
    encodeUtf8String(username),
    encodeUtf8String(password),
  ]);
  const body = Buffer.concat([varHeader, payload]);
  return Buffer.concat([Buffer.from([0x10]), encodeRemainingLength(body.length), body]);
}

function buildSubscribePacket(packetId, topic) {
  const idBuf = Buffer.allocUnsafe(2);
  idBuf.writeUInt16BE(packetId & 0xffff, 0);
  const body = Buffer.concat([idBuf, encodeUtf8String(topic), Buffer.from([0x00])]);
  return Buffer.concat([Buffer.from([0x82]), encodeRemainingLength(body.length), body]);
}

function buildPublishPacket(topic, jsonPayload) {
  const topicBuf = encodeUtf8String(topic);
  const payloadBuf = Buffer.from(
    typeof jsonPayload === 'string' ? jsonPayload : JSON.stringify(jsonPayload),
    'utf8',
  );
  const body = Buffer.concat([topicBuf, payloadBuf]);
  return Buffer.concat([Buffer.from([0x30]), encodeRemainingLength(body.length), body]);
}

function buildPubAckPacket(packetId) {
  const buf = Buffer.allocUnsafe(4);
  buf[0] = 0x40;
  buf[1] = 0x02;
  buf.writeUInt16BE(packetId & 0xffff, 2);
  return buf;
}

const PINGREQ_PACKET = Buffer.from([0xc0, 0x00]);
const DISCONNECT_PACKET = Buffer.from([0xe0, 0x00]);

function decodeNextPacket(buffer) {
  if (buffer.length < 2) return null;
  const headerByte = buffer[0];
  let multiplier = 1;
  let value = 0;
  let offset = 1;
  let byte = 0;
  do {
    if (offset >= buffer.length) return null;
    byte = buffer[offset++];
    value += (byte & 0x7f) * multiplier;
    multiplier *= 128;
    if (multiplier > 128 * 128 * 128 * 128) {
      throw new Error('Malformed MQTT remaining length');
    }
  } while ((byte & 0x80) !== 0);

  const totalLength = offset + value;
  if (buffer.length < totalLength) return null;

  return {
    type: headerByte >> 4,
    flags: headerByte & 0x0f,
    payload: buffer.subarray(offset, totalLength),
    bytesRead: totalLength,
  };
}

function mergePrintState(target, delta) {
  if (!delta || typeof delta !== 'object') return target;
  for (const [k, v] of Object.entries(delta)) {
    if (v === undefined) continue;
    if (k === 'ams' && v && typeof v === 'object') {
      target.ams = target.ams && typeof target.ams === 'object' ? { ...target.ams } : {};
      for (const [ak, av] of Object.entries(v)) {
        if (av !== undefined) target.ams[ak] = av;
      }
    } else if (k === 'vt_tray' && v && typeof v === 'object') {
      target.vt_tray = { ...(target.vt_tray || {}), ...v };
    } else {
      target[k] = v;
    }
  }
  return target;
}

function normalizeConnectionMode(mode) {
  const m = String(mode || 'auto').trim().toLowerCase();
  if (m === 'lan' || m === 'cloud') return m;
  return 'auto';
}

function probeTcpPort(host, port = 8883, timeoutMs = 1800) {
  return new Promise((resolve) => {
    if (!host) {
      resolve(false);
      return;
    }
    let settled = false;
    const sock = net.createConnection({ host: String(host).trim(), port, timeout: timeoutMs });
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.removeAllListeners();
      try { sock.destroy(); } catch { /* noop */ }
      resolve(ok);
    };
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

/**
 * Persistent TLS MQTT 3.1.1 client for Bambu Lab printers.
 * Supports direct LAN, Bambu Cloud MQTT, and automatic LAN -> Cloud failover (`connectionMode: 'auto'`).
 * Emits: 'update' (snapshot)
 */
class BambuLanClient extends EventEmitter {
  constructor(config) {
    super();
    this.config = this._normalizeConfig(config);
    this.socket = null;
    this.rxBuffer = Buffer.alloc(0);
    this.printState = {};
    this.connected = false;
    this.activeTransport = null; // 'lan' | 'cloud' | null
    this.disposed = false;
    this.seqId = 1;
    this.packetId = 1;
    this.pingTimer = null;
    this.pingTimeout = null;
    this.reconnectTimer = null;
    this.lanProbeTimer = null;
    this.failCount = 0;
    this.cloudAuthExpired = false;
    this.lastUpdated = null;
    this.lastError = null;
    this.discoveredInfo = null;
  }

  _normalizeConfig(raw = {}) {
    return {
      host: String(raw.host || '').trim(),
      serial: String(raw.serial || '').trim(),
      token: String(raw.token || '').trim(),
      model: String(raw.model || '').trim(),
      printerName: String(raw.printerName || '').trim(),
      connectionMode: normalizeConnectionMode(raw.connectionMode),
      cloudToken: String(raw.cloudToken || '').trim(),
      cloudUsername: String(raw.cloudUsername || '').trim(),
      cloudRegion: normalizeRegion(raw.cloudRegion),
      cloudEmail: String(raw.cloudEmail || '').trim(),
      source: raw.source || 'settings',
    };
  }

  hasLanConfig() {
    return Boolean(this.config.host && this.config.serial && this.config.token);
  }

  hasCloudConfig() {
    return Boolean(this.config.cloudToken && this.config.cloudUsername && this.config.serial);
  }

  isConfigured() {
    if (this.config.connectionMode === 'lan') return this.hasLanConfig();
    if (this.config.connectionMode === 'cloud') return this.hasCloudConfig();
    return this.hasLanConfig() || this.hasCloudConfig();
  }

  updateConfig(rawConfig) {
    const next = this._normalizeConfig(rawConfig);
    const changed =
      next.host !== this.config.host ||
      next.serial !== this.config.serial ||
      next.token !== this.config.token ||
      next.model !== this.config.model ||
      next.printerName !== this.config.printerName ||
      next.connectionMode !== this.config.connectionMode ||
      next.cloudToken !== this.config.cloudToken ||
      next.cloudUsername !== this.config.cloudUsername ||
      next.cloudRegion !== this.config.cloudRegion;

    const tokenChanged = next.cloudToken !== this.config.cloudToken;
    this.config = next;
    if (tokenChanged) {
      this.cloudAuthExpired = false;
    }
    if (changed && !this.disposed) {
      this.printState = {};
      this.failCount = 0;
      this.reconnectNow();
    }
  }

  start() {
    this.disposed = false;
    this._connect();
  }

  dispose() {
    this.disposed = true;
    this._clearTimers();
    this._closeSocket(true);
  }

  reconnectNow(preferredTransport = null) {
    if (this.disposed) return;
    this._clearTimers();
    this._closeSocket(false);
    this._connect(preferredTransport);
  }

  async checkLanReturn() {
    if (this.disposed) return false;
    if (this.config.connectionMode !== 'auto') return false;
    if (this.activeTransport !== 'cloud' || !this.hasLanConfig()) return false;
    const reachable = await probeTcpPort(this.config.host, 8883, 1500);
    if (reachable && !this.disposed && this.activeTransport === 'cloud') {
      this.failCount = 0;
      this.reconnectNow('lan');
      return true;
    }
    return false;
  }

  requestPushAll() {
    if (!this.connected || !this.socket || !this.config.serial) {
      this.reconnectNow();
      return;
    }
    try {
      const topic = `device/${this.config.serial}/request`;
      const pkt = buildPublishPacket(topic, {
        pushing: {
          sequence_id: String(this.seqId++),
          command: 'pushall',
          version: 1,
          push_target: 1,
        },
      });
      this.socket.write(pkt);
    } catch {
      this.reconnectNow();
    }
  }

  /**
   * Publishes a JSON command to `device/<serial>/request` over the active MQTT connection.
   */
  publishCommand(payload) {
    if (!this.connected || !this.socket || !this.config.serial) {
      throw new Error('Máy in chưa kết nối MQTT — không thể gửi lệnh.');
    }
    const cloned = JSON.parse(JSON.stringify(payload));
    if (cloned.print && (cloned.print.sequence_id === undefined || cloned.print.sequence_id === '0')) {
      cloned.print.sequence_id = String(this.seqId++);
    }
    const topic = `device/${this.config.serial}/request`;
    this.socket.write(buildPublishPacket(topic, cloned));
    return cloned;
  }

  getSnapshot() {
    const p = this.printState;
    const rawState = String(p.gcode_state || '').toUpperCase();
    const nozzleActual = typeof p.nozzle_temper === 'number' ? p.nozzle_temper : null;
    const nozzleTarget = typeof p.nozzle_target_temper === 'number' ? p.nozzle_target_temper : null;
    const bedActual = typeof p.bed_temper === 'number' ? p.bed_temper : null;
    const bedTarget = typeof p.bed_target_temper === 'number' ? p.bed_target_temper : null;
    const chamberActual = typeof p.chamber_temper === 'number' ? p.chamber_temper : null;

    const percent = typeof p.mc_percent === 'number' ? Math.max(0, Math.min(100, Math.round(p.mc_percent))) : null;
    const remainingMin = typeof p.mc_remaining_time === 'number' ? Math.max(0, Math.round(p.mc_remaining_time)) : null;
    const currentLayer = typeof p.layer_num === 'number' ? p.layer_num : null;
    const totalLayers = typeof p.total_layer_num === 'number' ? p.total_layer_num : null;
    const stageCode = p.stg_cur !== undefined && p.stg_cur !== null ? Number(p.stg_cur) : null;
    const printError = typeof p.print_error === 'number' ? p.print_error : 0;
    const hms = Array.isArray(p.hms) ? p.hms : [];

    let filament = null;
    if (p.vt_tray && (p.vt_tray.tray_type || p.vt_tray.tray_sub_brands)) {
      filament = {
        source: 'Cuộn ngoài',
        type: p.vt_tray.tray_sub_brands || p.vt_tray.tray_type || '',
        color: p.vt_tray.tray_color || '',
      };
    }

    const amsTrays = [];
    if (p.ams && Array.isArray(p.ams.ams)) {
      for (const unit of p.ams.ams) {
        if (!unit || !Array.isArray(unit.tray)) continue;
        for (const t of unit.tray) {
          if (t && (t.tray_type || t.tray_sub_brands)) {
            amsTrays.push({
              slot: Number(unit.id || 0) * 4 + Number(t.id || 0) + 1,
              type: t.tray_sub_brands || t.tray_type,
              color: t.tray_color || '',
              remain: typeof t.remain === 'number' && t.remain >= 0 ? t.remain : null,
            });
          }
        }
      }
    }

    return {
      connected: this.connected,
      transport: this.activeTransport,
      connectionMode: this.config.connectionMode,
      hasLanConfig: this.hasLanConfig(),
      hasCloudConfig: this.hasCloudConfig(),
      configured: this.isConfigured(),
      cloudRegion: this.config.cloudRegion,
      cloudBroker: getCloudMqttHost(this.config.cloudRegion),
      cloudEmail: this.config.cloudEmail,
      cloudAuthExpired: this.cloudAuthExpired,
      hasData: Object.keys(p).length > 0,
      host: this.config.host,
      serial: this.config.serial,
      model: formatModelLabel(this.config.model || (this.discoveredInfo && this.discoveredInfo.model)),
      printerName: this.config.printerName || (this.discoveredInfo && this.discoveredInfo.name) || '',
      firmware: (this.discoveredInfo && this.discoveredInfo.version) || '',
      state: rawState || (this.connected ? 'CONNECTED' : 'OFFLINE'),
      stageCode,
      stageLabel: getStageLabel(stageCode),
      filename: p.subtask_name || p.gcode_file || '',
      percent,
      remainingMin,
      currentLayer,
      totalLayers,
      nozzle: { actual: nozzleActual, target: nozzleTarget },
      bed: { actual: bedActual, target: bedTarget },
      chamber: chamberActual,
      speedLabel: getSpeedLabel(p.spd_lvl, p.spd_mag),
      wifiSignal: p.wifi_signal || '',
      printError,
      hms,
      filament,
      amsTrays,
      lastUpdated: this.lastUpdated,
      error: this.lastError,
    };
  }

  _clearTimers() {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.pingTimeout) { clearTimeout(this.pingTimeout); this.pingTimeout = null; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.lanProbeTimer) { clearInterval(this.lanProbeTimer); this.lanProbeTimer = null; }
  }

  _closeSocket(sendDisconnect) {
    const s = this.socket;
    this.socket = null;
    this.rxBuffer = Buffer.alloc(0);
    if (s) {
      s.removeAllListeners();
      if (sendDisconnect && this.connected) {
        try { s.write(DISCONNECT_PACKET); } catch { /* noop */ }
      }
      try { s.destroy(); } catch { /* noop */ }
    }
    this.connected = false;
    this.activeTransport = null;
  }

  _chooseTransport(preferred = null) {
    const mode = this.config.connectionMode;
    const canLan = this.hasLanConfig();
    const canCloud = this.hasCloudConfig() && !this.cloudAuthExpired;

    if (mode === 'lan') return canLan ? 'lan' : null;
    if (mode === 'cloud') return canCloud ? 'cloud' : null;

    // mode === 'auto'
    if (preferred === 'cloud' && canCloud) return 'cloud';
    if (preferred === 'lan' && canLan) return 'lan';
    if (canLan) return 'lan';
    if (canCloud) return 'cloud';
    return null;
  }

  _connect(preferredTransport = null) {
    if (this.disposed) return;

    const transport = this._chooseTransport(preferredTransport);
    if (!transport) {
      this.connected = false;
      this.activeTransport = null;
      if (this.cloudAuthExpired && !this.hasLanConfig()) {
        this.lastError = 'Token Bambu Cloud đã hết hạn — vui lòng đăng nhập lại';
      } else if (this.config.connectionMode === 'cloud') {
        this.lastError = 'Chưa đăng nhập Bambu Cloud hoặc thiếu số Serial máy in';
      } else {
        this.lastError = 'Chưa có đủ thông tin kết nối (LAN hoặc Bambu Cloud)';
      }
      this.emit('update', this.getSnapshot());
      return;
    }

    this._closeSocket(false);

    const isCloud = transport === 'cloud';
    const mqttHost = isCloud ? getCloudMqttHost(this.config.cloudRegion) : this.config.host;
    const mqttUser = isCloud ? this.config.cloudUsername : 'bblp';
    const mqttPass = isCloud ? this.config.cloudToken : this.config.token;
    const keepAliveSec = isCloud ? 60 : 30;
    // Fast LAN timeout in auto mode when Cloud fallback is ready so away-from-home switchover is snappy
    const connectTimeoutMs = (!isCloud && this.config.connectionMode === 'auto' && this.hasCloudConfig() && !this.cloudAuthExpired)
      ? 4500
      : 8000;

    const tlsOpts = {
      host: mqttHost,
      port: 8883,
      rejectUnauthorized: isCloud,
      timeout: connectTimeoutMs,
    };
    if (isCloud) {
      tlsOpts.servername = mqttHost;
    }

    const sock = tls.connect(tlsOpts);
    this.socket = sock;

    let handshakeDone = false;

    const onDisconnect = (errMsg, opts = {}) => {
      if (this.socket !== sock) return;
      this._clearTimers();
      this._closeSocket(false);
      this.failCount += 1;
      this.lastError = errMsg || (isCloud ? 'Mất kết nối Bambu Cloud' : 'Mất kết nối LAN');

      // Immediate LAN -> Cloud failover in auto mode when LAN is unreachable
      if (
        !isCloud &&
        this.config.connectionMode === 'auto' &&
        this.hasCloudConfig() &&
        !this.cloudAuthExpired &&
        !opts.authRejected
      ) {
        this.emit('update', this.getSnapshot());
        this._connect('cloud');
        return;
      }

      // Stop retry loop if Cloud rejected token (requires re-login)
      if (isCloud && opts.authRejected) {
        this.cloudAuthExpired = true;
        this.emit('update', this.getSnapshot());
        return;
      }

      this.emit('update', this.getSnapshot());
      this._scheduleReconnect(isCloud);
    };

    sock.on('secureConnect', () => {
      if (this.socket !== sock) return;
      sock.setTimeout(0);
      const clientId = `agy-bambu-${Math.random().toString(16).slice(2, 10)}`;
      try {
        sock.write(buildConnectPacket(clientId, mqttUser, mqttPass, keepAliveSec));
      } catch (e) {
        onDisconnect(e.message);
      }
    });

    sock.on('data', (chunk) => {
      if (this.socket !== sock) return;
      if (this.pingTimeout) {
        clearTimeout(this.pingTimeout);
        this.pingTimeout = null;
      }
      this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);
      try {
        let pkt;
        while ((pkt = decodeNextPacket(this.rxBuffer)) !== null) {
          this.rxBuffer = this.rxBuffer.subarray(pkt.bytesRead);
          if (pkt.type === 2) {
            const returnCode = pkt.payload.length >= 2 ? pkt.payload[1] : 255;
            if (returnCode !== 0) {
              const authRejected = returnCode === 4 || returnCode === 5;
              const reasons = isCloud
                ? {
                    4: 'Sai định dạng tài khoản Bambu Cloud (UID)',
                    5: 'Token Bambu Cloud đã hết hạn hoặc bị từ chối — hãy đăng nhập lại',
                  }
                : {
                    4: 'Sai định dạng tài khoản MQTT',
                    5: 'Sai LAN Access Code (BAMBU_TOKEN)',
                  };
              onDisconnect(reasons[returnCode] || `MQTT bị từ chối (mã ${returnCode})`, { authRejected });
              return;
            }
            handshakeDone = true;
            this.connected = true;
            this.activeTransport = transport;
            this.failCount = 0;
            this.lastError = null;
            if (isCloud) this.cloudAuthExpired = false;
            const reportTopic = `device/${this.config.serial}/report`;
            sock.write(buildSubscribePacket(this.packetId++, reportTopic));
            this.requestPushAll();
            this._startKeepAlive(isCloud);
            if (isCloud && this.config.connectionMode === 'auto' && this.hasLanConfig()) {
              this._startLanReturnProbe();
            }
            this.emit('update', this.getSnapshot());
          } else if (pkt.type === 3) {
            this._handlePublish(pkt);
          }
        }
      } catch (e) {
        onDisconnect(`Lỗi giải mã MQTT: ${e.message}`);
      }
    });

    sock.on('timeout', () => {
      onDisconnect(
        handshakeDone
          ? 'Kết nối quá thời gian chờ'
          : isCloud
            ? `Không kết nối được tới Bambu Cloud (${mqttHost}:8883)`
            : `Không kết nối được tới máy in LAN (${mqttHost}:8883)`,
      );
    });

    sock.on('error', (err) => {
      const code = err && err.code ? err.code : '';
      if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT' || code === 'ENOTFOUND') {
        onDisconnect(
          isCloud
            ? `Không kết nối được tới Bambu Cloud (${mqttHost})`
            : `Máy in tắt hoặc không ở trong mạng LAN (${mqttHost})`,
        );
      } else {
        onDisconnect(err.message || 'Lỗi TLS/MQTT');
      }
    });

    sock.on('close', () => {
      if (this.socket === sock) {
        onDisconnect(isCloud ? 'Bambu Cloud đã ngắt kết nối' : 'Máy in LAN đã ngắt kết nối');
      }
    });
  }

  _handlePublish(pkt) {
    const p = pkt.payload;
    if (p.length < 2) return;
    const topicLen = p.readUInt16BE(0);
    let offset = 2 + topicLen;
    const qos = (pkt.flags >> 1) & 0x03;
    if (qos > 0) {
      if (p.length < offset + 2) return;
      const msgId = p.readUInt16BE(offset);
      offset += 2;
      if (qos === 1 && this.socket) {
        try { this.socket.write(buildPubAckPacket(msgId)); } catch { /* noop */ }
      }
    }
    if (offset >= p.length) return;
    const bodyText = p.subarray(offset).toString('utf8');
    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return;
    }
    if (parsed && parsed.print && typeof parsed.print === 'object') {
      mergePrintState(this.printState, parsed.print);
      this.lastUpdated = new Date();
      this.lastError = null;
      this.emit('update', this.getSnapshot());
    }
  }

  _startKeepAlive(isCloud) {
    if (this.pingTimer) clearInterval(this.pingTimer);
    const intervalMs = isCloud ? 35000 : 20000;
    this.pingTimer = setInterval(() => {
      if (!this.connected || !this.socket) return;
      try {
        this.socket.write(PINGREQ_PACKET);
        if (this.pingTimeout) clearTimeout(this.pingTimeout);
        this.pingTimeout = setTimeout(() => {
          if (this.socket) this.socket.destroy();
        }, 12000);
      } catch {
        if (this.socket) this.socket.destroy();
      }
    }, intervalMs);
  }

  _startLanReturnProbe() {
    if (this.lanProbeTimer) clearInterval(this.lanProbeTimer);
    this.lanProbeTimer = setInterval(() => {
      void this.checkLanReturn();
    }, 120000);
  }

  _scheduleReconnect(lastWasCloud = false) {
    if (this.disposed) return;
    const delayMs = Math.min(15000, 4000 * Math.max(1, Math.min(this.failCount, 4)));
    this.reconnectTimer = setTimeout(async () => {
      if (this.disposed) return;
      // After 3 failed LAN attempts, try SSDP in case DHCP changed the printer's IP
      if (!lastWasCloud && this.config.connectionMode !== 'cloud' && this.failCount > 0 && this.failCount % 3 === 0 && this.config.serial) {
        const discovered = await discoverPrintersSsdp(this.config.serial, 3000);
        const match = discovered.find((d) => d.serial === this.config.serial);
        if (match) {
          this.discoveredInfo = match;
          if (match.host && match.host !== this.config.host) {
            this.config.host = match.host;
          }
        }
      }
      this._connect();
    }, delayMs);
  }
}

/**
 * One-shot live TLS MQTT 3.1.1 handshake + initial telemetry check for Setup Wizard.
 * Supports mode: 'lan' (default) and mode: 'cloud'.
 * Resolves to { ok, transport, error, state, percent, nozzle, bed, filename }.
 */
function testPrinterConnection(params, timeoutMs = 8000) {
  const mode = params && params.mode === 'cloud' ? 'cloud' : 'lan';
  const serial = String((params && params.serial) || '').trim();
  const isCloud = mode === 'cloud';
  const mqttHost = isCloud
    ? getCloudMqttHost(params && params.cloudRegion)
    : String((params && params.host) || '').trim();
  const mqttUser = isCloud ? String((params && params.cloudUsername) || '').trim() : 'bblp';
  const mqttPass = isCloud
    ? String((params && params.cloudToken) || '').trim()
    : String((params && params.token) || '').trim();

  return new Promise((resolve) => {
    if (!mqttHost || !serial || !mqttUser || !mqttPass) {
      resolve({
        ok: false,
        transport: mode,
        error: isCloud
          ? 'Thiếu thông tin Bambu Cloud (UID / Access Token / Serial)'
          : 'Thiếu IP LAN, Serial hoặc Access Code',
      });
      return;
    }

    let settled = false;
    let rxBuffer = Buffer.alloc(0);
    let connAcked = false;
    let dataTimer = null;
    const printState = {};

    const tlsOpts = {
      host: mqttHost,
      port: 8883,
      rejectUnauthorized: isCloud,
      timeout: timeoutMs,
    };
    if (isCloud) tlsOpts.servername = mqttHost;

    const sock = tls.connect(tlsOpts);

    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      if (dataTimer) clearTimeout(dataTimer);
      sock.removeAllListeners();
      if (connAcked) {
        try { sock.write(DISCONNECT_PACKET); } catch { /* noop */ }
      }
      try { sock.destroy(); } catch { /* noop */ }
      resolve({ transport: mode, ...res });
    };

    const overallTimer = setTimeout(() => {
      if (connAcked) {
        finish({ ok: true, state: 'CONNECTED', hasTelemetry: false });
      } else {
        finish({ ok: false, error: `Quá thời gian chờ kết nối tới ${mqttHost}:8883` });
      }
    }, timeoutMs);

    sock.on('secureConnect', () => {
      const clientId = `agy-bambu-test-${Math.random().toString(16).slice(2, 10)}`;
      try {
        sock.write(buildConnectPacket(clientId, mqttUser, mqttPass, 20));
      } catch (e) {
        finish({ ok: false, error: e.message });
      }
    });

    sock.on('data', (chunk) => {
      rxBuffer = rxBuffer.length === 0 ? chunk : Buffer.concat([rxBuffer, chunk]);
      try {
        let pkt;
        while ((pkt = decodeNextPacket(rxBuffer)) !== null) {
          rxBuffer = rxBuffer.subarray(pkt.bytesRead);
          if (pkt.type === 2) {
            const rc = pkt.payload.length >= 2 ? pkt.payload[1] : 255;
            if (rc !== 0) {
              const reasons = isCloud
                ? {
                    4: 'Sai định dạng tài khoản Bambu Cloud (UID)',
                    5: 'Bambu Cloud từ chối Access Token (sai hoặc hết hạn)',
                  }
                : {
                    4: 'Sai định dạng tài khoản MQTT',
                    5: 'Sai LAN Access Code (máy in từ chối xác thực)',
                  };
              finish({ ok: false, error: reasons[rc] || `Broker từ chối kết nối MQTT (mã ${rc})` });
              return;
            }
            connAcked = true;
            sock.write(buildSubscribePacket(1, `device/${serial}/report`));
            sock.write(buildPublishPacket(`device/${serial}/request`, {
              pushing: { sequence_id: '1', command: 'pushall', version: 1, push_target: 1 },
            }));
            dataTimer = setTimeout(() => {
              finish({ ok: true, state: 'CONNECTED', hasTelemetry: false });
            }, isCloud ? 3500 : 2500);
          } else if (pkt.type === 3) {
            const p = pkt.payload;
            if (p.length < 2) continue;
            const topicLen = p.readUInt16BE(0);
            let offset = 2 + topicLen;
            const qos = (pkt.flags >> 1) & 0x03;
            if (qos > 0) offset += 2;
            if (offset >= p.length) continue;
            try {
              const parsed = JSON.parse(p.subarray(offset).toString('utf8'));
              if (parsed && parsed.print && typeof parsed.print === 'object') {
                mergePrintState(printState, parsed.print);
                if (
                  printState.gcode_state ||
                  typeof printState.nozzle_temper === 'number' ||
                  typeof printState.bed_temper === 'number'
                ) {
                  finish({
                    ok: true,
                    hasTelemetry: true,
                    state: String(printState.gcode_state || 'CONNECTED').toUpperCase(),
                    percent: typeof printState.mc_percent === 'number' ? Math.round(printState.mc_percent) : null,
                    nozzle: typeof printState.nozzle_temper === 'number' ? printState.nozzle_temper : null,
                    bed: typeof printState.bed_temper === 'number' ? printState.bed_temper : null,
                    filename: printState.subtask_name || printState.gcode_file || '',
                  });
                  return;
                }
              }
            } catch {
              // Ignore non-JSON frame
            }
          }
        }
      } catch (e) {
        finish({ ok: false, error: `Lỗi giải mã MQTT: ${e.message}` });
      }
    });

    sock.on('timeout', () => {
      finish({
        ok: false,
        error: isCloud
          ? `Không kết nối được tới Bambu Cloud (${mqttHost}:8883)`
          : `Không kết nối được tới ${mqttHost}:8883 (máy in tắt hoặc sai IP)`,
      });
    });

    sock.on('error', (err) => {
      const code = err && err.code ? err.code : '';
      if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT' || code === 'ENOTFOUND') {
        finish({
          ok: false,
          error: isCloud
            ? `Không truy cập được Bambu Cloud (${mqttHost}:8883)`
            : `Không kết nối được tới ${mqttHost}:8883 (máy in đang tắt hoặc khác mạng LAN)`,
        });
      } else {
        finish({ ok: false, error: err.message || 'Lỗi kết nối TLS/MQTT' });
      }
    });

    sock.on('close', () => {
      if (!settled) {
        finish(connAcked
          ? { ok: true, state: 'CONNECTED', hasTelemetry: false }
          : { ok: false, error: 'Kết nối bị đóng trước khi xác thực' });
      }
    });
  });
}

module.exports = {
  BambuLanClient,
  BambuPrinterClient: BambuLanClient,
  resolvePrinterConfig,
  findLocalSources,
  discoverPrintersSsdp,
  testPrinterConnection,
  probeTcpPort,
  normalizeConnectionMode,
  formatModelLabel,
  normalizeModelCode,
  getStageLabel,
  MODEL_OPTIONS,
};
