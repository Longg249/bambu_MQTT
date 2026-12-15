'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { normalizeModelCode } = require('./bambuMqtt');

const MODEL_TO_PROFILE_PREFIX = {
  a1: 'Bambu Lab A1',
  a1mini: 'Bambu Lab A1 mini',
  p1p: 'Bambu Lab P1P',
  p1s: 'Bambu Lab P1S',
  p2s: 'Bambu Lab P2S',
  x1c: 'Bambu Lab X1 Carbon',
  x1e: 'Bambu Lab X1E',
  h2d: 'Bambu Lab H2D',
  h2dpro: 'Bambu Lab H2D Pro',
  h2s: 'Bambu Lab H2S',
  h2c: 'Bambu Lab H2C',
  x2d: 'Bambu Lab X2D',
};

const MODEL_TO_SUFFIX_TAG = {
  a1: '@BBL A1',
  a1mini: '@BBL A1M',
  p1p: '@BBL P1P',
  p1s: '@BBL X1C',
  p2s: '@BBL P2S',
  x1c: '@BBL X1C',
  x1e: '@BBL X1C',
  h2d: '@BBL H2D',
  h2dpro: '@BBL H2D',
  h2s: '@BBL H2S',
  h2c: '@BBL H2C',
  x2d: '@BBL X2D',
};

const BED_TYPE_OPTIONS = [
  { id: 'textured_plate', slicerName: 'Textured PEI Plate', label: 'Textured PEI Plate (Bàn nhám PEI)' },
  { id: 'hot_plate', slicerName: 'High Temp Plate', label: 'Smooth PEI / High Temp Plate (Bàn trơn)' },
  { id: 'supertack_plate', slicerName: 'Supertack Plate', label: 'Cool Plate SuperTack' },
  { id: 'cool_plate', slicerName: 'Cool Plate', label: 'Cool Plate' },
  { id: 'engineering_plate', slicerName: 'Engineering Plate', label: 'Engineering Plate' },
];

const INCLUDE_METADATA_KEYS = new Set([
  'name', 'type', 'from', 'instantiation', 'inherits', 'include', 'setting_id',
]);

function readMcpSlicerPath() {
  try {
    const mcpPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    if (!fs.existsSync(mcpPath)) return '';
    const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
    const env = mcp?.mcpServers?.['bambu-printer']?.env;
    return String(env?.SLICER_PATH || env?.BAMBU_STUDIO_PATH || '').trim();
  } catch {
    return '';
  }
}

function readBambuStudioPresets() {
  try {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const confPath = process.platform === 'win32'
      ? path.join(appData, 'BambuStudio', 'BambuStudio.conf')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'BambuStudio', 'BambuStudio.conf')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'BambuStudio', 'BambuStudio.conf');
    if (!fs.existsSync(confPath)) return null;
    const raw = fs.readFileSync(confPath, 'utf8').replace(/^\uFEFF/, '').replace(/\r?\n# MD5 checksum.*$/s, '');
    const conf = JSON.parse(raw);
    return {
      machine: conf?.presets?.machine || '',
      process: conf?.presets?.process || '',
      filament: Array.isArray(conf?.presets?.filaments) ? (conf.presets.filaments[0] || '') : '',
      filamentColor: typeof conf?.presets?.filament_colors === 'string'
        ? conf.presets.filament_colors.split(';')[0].trim()
        : '',
      bedType: conf?.user_bed_type_list && conf?.presets?.machine
        ? (conf.user_bed_type_list[conf.presets.machine] || '')
        : '',
    };
  } catch {
    return null;
  }
}

/**
 * Discovers installed Bambu Studio / OrcaSlicer / FULU executable and its profiles root.
 */
function discoverSlicer(overridePath = '') {
  const candidates = [];
  if (overridePath && String(overridePath).trim()) {
    candidates.push(String(overridePath).trim());
  }
  const mcpSlicer = readMcpSlicerPath();
  if (mcpSlicer) candidates.push(mcpSlicer);

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(pf, 'Bambu Studio', 'bambu-studio.exe'),
      path.join(pf86, 'Bambu Studio', 'bambu-studio.exe'),
      path.join(localApp, 'Programs', 'Bambu Studio', 'bambu-studio.exe'),
      path.join(pf, 'OrcaSlicer-bambulab', 'orca-slicer.exe'),
      path.join(pf, 'OrcaSlicer', 'orca-slicer.exe'),
      path.join(localApp, 'Programs', 'OrcaSlicer', 'orca-slicer.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio',
      '/Applications/OrcaSlicer-bambulab.app/Contents/MacOS/OrcaSlicer',
      '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer',
    );
  } else {
    candidates.push(
      '/usr/bin/bambu-studio',
      '/usr/local/bin/bambu-studio',
      '/usr/bin/orca-slicer',
      '/usr/local/bin/orca-slicer',
    );
  }

  for (const exe of candidates) {
    if (!exe || !fs.existsSync(exe)) continue;
    const lower = exe.toLowerCase();
    const kind = lower.includes('orca') ? 'orcaslicer' : 'bambustudio';
    const profilesRoot = findProfilesRoot(exe);
    return {
      executable: exe,
      kind,
      displayName: kind === 'orcaslicer' ? 'OrcaSlicer' : 'Bambu Studio',
      profilesRoot,
    };
  }
  return null;
}

function findProfilesRoot(exePath) {
  const dir = path.dirname(exePath);
  const candidates = [
    path.join(dir, 'resources', 'profiles'),
    path.join(dir, 'Resources', 'profiles'),
    path.resolve(dir, '..', 'Resources', 'profiles'),
    path.resolve(dir, '..', 'resources', 'profiles'),
    path.resolve(dir, '..', 'share', 'BambuStudio', 'profiles'),
    path.resolve(dir, '..', 'share', 'OrcaSlicer', 'profiles'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'BBL', 'machine'))) {
      return c;
    }
  }
  return '';
}

function findUserProfileDirs(slicerKind = 'bambustudio') {
  const dirs = [];
  const appName = slicerKind === 'orcaslicer' ? 'OrcaSlicer' : 'BambuStudio';
  const base = process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName, 'user')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', appName, 'user')
      : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName, 'user');
  if (!fs.existsSync(base)) return dirs;
  try {
    for (const entry of fs.readdirSync(base)) {
      const full = path.join(base, entry);
      if (fs.statSync(full).isDirectory()) {
        dirs.push(full);
      }
    }
  } catch {
    // ignore
  }
  return dirs;
}

function collectJsonFiles(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && e.name.toLowerCase().endsWith('.json')) out.push(full);
    }
  }
  return out;
}

function buildProfileIndex(profilesRoot, userDirs = []) {
  const index = new Map();
  const bblRoot = path.join(profilesRoot, 'BBL');
  const sources = [
    { dir: path.join(bblRoot, 'machine'), inferredType: 'machine', isUser: false },
    { dir: path.join(bblRoot, 'process'), inferredType: 'process', isUser: false },
    { dir: path.join(bblRoot, 'filament'), inferredType: 'filament', isUser: false },
    ...userDirs.flatMap((u) => [
      { dir: path.join(u, 'process'), inferredType: 'process', isUser: true },
      { dir: path.join(u, 'filament'), inferredType: 'filament', isUser: true },
    ]),
  ];

  for (const src of sources) {
    for (const filePath of collectJsonFiles(src.dir)) {
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
        const name = data.name;
        if (typeof name !== 'string' || !name.trim()) continue;
        if (!data.type) data.type = src.inferredType;
        if (!index.has(name)) {
          index.set(name, { filePath, data, isUser: src.isUser });
        }
      } catch {
        // Skip malformed files
      }
    }
  }
  return index;
}

function listProfilesForModel(profilesRoot, modelCode, nozzleDiameter = '0.4', slicerKind = 'bambustudio') {
  if (!profilesRoot) return { machine: '', processes: [], filaments: [] };
  const normModel = normalizeModelCode(modelCode || 'a1');
  const prefix = MODEL_TO_PROFILE_PREFIX[normModel] || 'Bambu Lab A1';
  const nozzleStr = String(nozzleDiameter || '0.4').trim();
  const machineLeaf = `${prefix} ${nozzleStr} nozzle`;
  const tag = MODEL_TO_SUFFIX_TAG[normModel] || '';
  const userDirs = findUserProfileDirs(slicerKind);
  const index = buildProfileIndex(profilesRoot, userDirs);

  const processes = [];
  const filaments = [];
  const otherNozzles = ['0.2', '0.4', '0.6', '0.8'].filter((n) => n !== nozzleStr);
  const tagRegex = tag ? new RegExp(`${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`, 'i') : null;

  for (const [name, entry] of index.entries()) {
    const d = entry.data;
    const isInstantiable =
      String(d.instantiation || '').toLowerCase() === 'true' ||
      (entry.isUser && String(d.from || '').toLowerCase() === 'user');
    if (!isInstantiable) continue;

    const compat = Array.isArray(d.compatible_printers) ? d.compatible_printers : [];
    const parentEntry = typeof d.inherits === 'string' ? index.get(d.inherits) : null;
    const parentCompat = parentEntry && Array.isArray(parentEntry.data.compatible_printers)
      ? parentEntry.data.compatible_printers
      : [];
    const effectiveCompat = compat.length > 0 ? compat : parentCompat;
    const mentionsWrongNozzle = otherNozzles.some((n) => name.includes(`${n} nozzle`));
    if (mentionsWrongNozzle) continue;

    let matchesMachine = false;
    if (effectiveCompat.length > 0) {
      matchesMachine = effectiveCompat.includes(machineLeaf);
    } else if (tagRegex) {
      matchesMachine = tagRegex.test(name) || (typeof d.inherits === 'string' && tagRegex.test(d.inherits));
    } else if (entry.isUser) {
      matchesMachine = true;
    }

    if (!matchesMachine) continue;

    if (d.type === 'process') {
      processes.push({ name, isUser: entry.isUser });
    } else if (d.type === 'filament') {
      filaments.push({ name, isUser: entry.isUser });
    }
  }

  processes.sort((a, b) => Number(b.isUser) - Number(a.isUser) || a.name.localeCompare(b.name));
  filaments.sort((a, b) => Number(b.isUser) - Number(a.isUser) || a.name.localeCompare(b.name));

  return {
    machine: index.has(machineLeaf) ? machineLeaf : '',
    processes,
    filaments,
  };
}

function flattenByName(leafName, index, visiting = new Set()) {
  if (visiting.has(leafName)) {
    throw new Error(`Phát hiện vòng lặp kế thừa profile: ${[...visiting, leafName].join(' -> ')}`);
  }
  const entry = index.get(leafName);
  if (!entry) {
    throw new Error(`Không tìm thấy profile "${leafName}" trong thư mục profile của slicer.`);
  }
  visiting.add(leafName);
  try {
    const data = entry.data;
    const parent = data.inherits;
    const merged = typeof parent === 'string' && parent.length > 0
      ? flattenByName(parent, index, visiting)
      : {};

    const rawInc = data.include;
    if (rawInc) {
      const names = Array.isArray(rawInc) ? rawInc : [rawInc];
      for (const incName of names) {
        if (typeof incName !== 'string' || !incName.trim()) continue;
        const incFlat = flattenByName(incName, index, visiting);
        for (const [k, v] of Object.entries(incFlat)) {
          if (!INCLUDE_METADATA_KEYS.has(k)) merged[k] = v;
        }
      }
    }

    Object.assign(merged, data);
    delete merged.include;
    return merged;
  } finally {
    visiting.delete(leafName);
  }
}

function applyCliConfigOverlay(machineFlat, profilesRoot) {
  const cliConfigPath = path.join(profilesRoot, 'BBL', 'cli_config.json');
  if (!fs.existsSync(cliConfigPath)) return;
  try {
    const cliConfig = JSON.parse(fs.readFileSync(cliConfigPath, 'utf8'));
    const printerSection = cliConfig && cliConfig.printer;
    if (!printerSection || typeof printerSection !== 'object') return;
    const modelKey = machineFlat.printer_model || String(machineFlat.name || '').replace(/\s+\d+\.\d+\s+nozzle.*$/, '');
    const block = printerSection[modelKey];
    if (block && block.machine_limits && typeof block.machine_limits === 'object') {
      Object.assign(machineFlat, block.machine_limits);
    }
  } catch {
    // Keep existing limits if cli_config.json cannot be parsed
  }
}

function normalizeForCli(flat, kind, leafName) {
  flat.inherits = leafName;
  if (kind === 'machine') flat.printer_settings_id = leafName;
  else if (kind === 'process') flat.print_settings_id = leafName;
  else if (kind === 'filament') flat.filament_settings_id = [leafName];
  delete flat.instantiation;
  delete flat.setting_id;
  delete flat.is_custom_defined;
  flat.from = 'User';
}

function normalizeHexColor(raw) {
  const s = String(raw || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toUpperCase()}`;
  if (/^[0-9a-fA-F]{8}$/.test(s)) return `#${s.slice(0, 6).toUpperCase()}`;
  return '';
}

function prepareFlattenedCliBundle({
  profilesRoot,
  slicerKind = 'bambustudio',
  machineLeaf,
  processLeaf,
  filamentLeaf,
  filamentColor = '',
  bedTypeName = 'Textured PEI Plate',
  nozzleType = '',
  nozzleVolumeType = 'Standard',
  enableSupport = null,
  infillPercent = null,
  tempDir,
}) {
  const userDirs = findUserProfileDirs(slicerKind);
  const index = buildProfileIndex(profilesRoot, userDirs);

  const machineFlat = flattenByName(machineLeaf, index);
  const processFlat = flattenByName(processLeaf, index);
  const filamentFlat = flattenByName(filamentLeaf, index);

  // Apply BBL model bed metadata + capture official printer model_id (e.g. N2S for A1)
  let printerModelId = '';
  if (typeof machineFlat.printer_model === 'string') {
    const modelEntry = index.get(machineFlat.printer_model);
    if (modelEntry && modelEntry.data) {
      if (typeof modelEntry.data.model_id === 'string' && modelEntry.data.model_id.trim()) {
        printerModelId = modelEntry.data.model_id.trim();
      }
      for (const k of ['default_bed_type', 'image_bed_type', 'not_support_bed_type']) {
        if (!(k in machineFlat) && k in modelEntry.data) {
          machineFlat[k] = modelEntry.data[k];
        }
      }
    }
  }

  // Derive nozzle_volume_type (GUI populates this; CLI asserts without it)
  const extruderCount = Array.isArray(machineFlat.nozzle_diameter) && machineFlat.nozzle_diameter.length > 0
    ? machineFlat.nozzle_diameter.length
    : 1;
  if (nozzleVolumeType) {
    machineFlat.nozzle_volume_type = Array(extruderCount).fill(nozzleVolumeType);
  } else if (!Array.isArray(machineFlat.nozzle_volume_type)) {
    const defVol = machineFlat.default_nozzle_volume_type;
    machineFlat.nozzle_volume_type = Array.isArray(defVol) ? [...defVol] : Array(extruderCount).fill('Standard');
  }

  if (nozzleType) {
    machineFlat.nozzle_type = Array.isArray(machineFlat.nozzle_type) && machineFlat.nozzle_type.length > 0
      ? machineFlat.nozzle_type.map(() => nozzleType)
      : nozzleType;
  }

  applyCliConfigOverlay(machineFlat, profilesRoot);

  // Match loaded spool color from live printer / BambuStudio.conf (avoids color mismatch in Print dialog)
  const normalizedColor = normalizeHexColor(filamentColor);
  if (normalizedColor) {
    filamentFlat.filament_colour = [normalizedColor];
  } else if (!Array.isArray(filamentFlat.filament_colour) || !filamentFlat.filament_colour[0]) {
    const studioColor = normalizeHexColor(readBambuStudioPresets()?.filamentColor);
    filamentFlat.filament_colour = [studioColor || '#00AE42'];
  }

  // Ensure compatible_printers includes our machineLeaf
  for (const target of [processFlat, filamentFlat]) {
    if (!Array.isArray(target.compatible_printers)) {
      target.compatible_printers = [machineLeaf];
    } else if (!target.compatible_printers.includes(machineLeaf)) {
      target.compatible_printers.push(machineLeaf);
    }
  }

  if (bedTypeName) {
    processFlat.curr_bed_type = bedTypeName;
  }
  if (enableSupport === true) {
    processFlat.enable_support = '1';
    processFlat.support_type = 'tree(auto)';
  } else if (enableSupport === false) {
    processFlat.enable_support = '0';
  }
  if (infillPercent !== null && infillPercent !== undefined && Number.isFinite(Number(infillPercent))) {
    processFlat.sparse_infill_density = `${Math.max(0, Math.min(100, Math.round(Number(infillPercent))))}%`;
  }

  normalizeForCli(machineFlat, 'machine', machineLeaf);
  normalizeForCli(processFlat, 'process', processLeaf);
  normalizeForCli(filamentFlat, 'filament', filamentLeaf);

  const machinePath = path.join(tempDir, 'machine.json');
  const processPath = path.join(tempDir, 'process.json');
  const filamentPath = path.join(tempDir, 'filament.json');

  fs.writeFileSync(machinePath, JSON.stringify(machineFlat, null, 2), 'utf8');
  fs.writeFileSync(processPath, JSON.stringify(processFlat, null, 2), 'utf8');
  fs.writeFileSync(filamentPath, JSON.stringify(filamentFlat, null, 2), 'utf8');

  return { machinePath, processPath, filamentPath, printerModelId };
}

// --- CRC-32 & Minimal ZIP Entry Patcher (fills empty printer_model_id from CLI output) ---

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Replaces a single text entry inside a standard 3MF ZIP archive while preserving all other entries
 * (including plate G-code bytes & MD5) verbatim.
 */
function patchZipTextEntry(filePath, targetEntryName, transformFn) {
  const buf = fs.readFileSync(filePath);
  const minEocd = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return false;

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const items = [];
  let pos = cdOffset;
  let foundTarget = false;

  for (let i = 0; i < totalEntries && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) return false;
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lho = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const cdRec = Buffer.from(buf.subarray(pos, pos + 46 + nameLen + extraLen + commentLen));
    pos += cdRec.length;

    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) return false;
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtraLen = buf.readUInt16LE(lho + 28);
    const localHeader = Buffer.from(buf.subarray(lho, lho + 30 + lNameLen + lExtraLen));
    const dataStart = lho + localHeader.length;
    let rawData = buf.subarray(dataStart, dataStart + compSize);

    if (name === targetEntryName && (method === 0 || method === 8)) {
      const currentText = (method === 8 ? zlib.inflateRawSync(rawData) : rawData).toString('utf8');
      const updatedText = transformFn(currentText);
      if (updatedText === null || updatedText === currentText) {
        return false;
      }
      const uncompBuf = Buffer.from(updatedText, 'utf8');
      const newCompBuf = method === 8 ? zlib.deflateRawSync(uncompBuf) : uncompBuf;
      const newCrc = crc32(uncompBuf);

      // Clear bit 3 (data descriptor) if set, since we write exact sizes & CRC directly
      localHeader.writeUInt16LE(localHeader.readUInt16LE(6) & ~0x0008, 6);
      localHeader.writeUInt32LE(newCrc, 14);
      localHeader.writeUInt32LE(newCompBuf.length, 18);
      localHeader.writeUInt32LE(uncompBuf.length, 22);

      cdRec.writeUInt16LE(cdRec.readUInt16LE(8) & ~0x0008, 8);
      cdRec.writeUInt32LE(newCrc, 16);
      cdRec.writeUInt32LE(newCompBuf.length, 20);
      cdRec.writeUInt32LE(uncompBuf.length, 24);

      rawData = newCompBuf;
      foundTarget = true;
    } else {
      // Preserve optional 12/16-byte data descriptor if bit 3 is set on untouched entries
      const gpFlag = localHeader.readUInt16LE(6);
      if (gpFlag & 0x0008) {
        const afterData = dataStart + compSize;
        const hasSig = afterData + 16 <= buf.length && buf.readUInt32LE(afterData) === 0x08074b50;
        const ddLen = hasSig ? 16 : 12;
        rawData = buf.subarray(dataStart, dataStart + compSize + ddLen);
      }
    }

    items.push({ localHeader, rawData, cdRec, crc, compSize, uncompSize });
  }

  if (!foundTarget) return false;

  const outChunks = [];
  let offset = 0;
  for (const it of items) {
    it.cdRec.writeUInt32LE(offset, 42);
    outChunks.push(it.localHeader, it.rawData);
    offset += it.localHeader.length + it.rawData.length;
  }

  const newCdOffset = offset;
  let newCdSize = 0;
  for (const it of items) {
    outChunks.push(it.cdRec);
    newCdSize += it.cdRec.length;
  }

  const eocd = Buffer.from(buf.subarray(eocdPos));
  eocd.writeUInt32LE(newCdSize, 12);
  eocd.writeUInt32LE(newCdOffset, 16);
  outChunks.push(eocd);

  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, Buffer.concat(outChunks));
  fs.renameSync(tmpPath, filePath);
  return true;
}

/**
 * Slices an .stl or unsliced .3mf into a ready-to-print .gcode.3mf using Bambu Studio / OrcaSlicer CLI.
 */
async function sliceModelFile({
  slicer,
  inputPath,
  outputPath,
  machineLeaf,
  processLeaf,
  filamentLeaf,
  filamentColor = '',
  bedTypeName = 'Textured PEI Plate',
  nozzleType = '',
  nozzleVolumeType = 'Standard',
  enableSupport = null,
  infillPercent = null,
  arrange = true,
  orient = false,
  timeoutMs = 180000,
}) {
  if (!slicer || !slicer.executable || !fs.existsSync(slicer.executable)) {
    throw new Error('Không tìm thấy Bambu Studio hoặc OrcaSlicer trên máy.');
  }
  if (!slicer.profilesRoot) {
    throw new Error(`Không tìm thấy thư mục profiles/BBL đi kèm với ${slicer.displayName}.`);
  }
  const absInput = path.resolve(inputPath);
  const absOutput = path.resolve(outputPath);
  const outDir = path.dirname(absOutput);
  const outName = path.basename(absOutput);
  fs.mkdirSync(outDir, { recursive: true });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-slice-'));
  try {
    const bundle = prepareFlattenedCliBundle({
      profilesRoot: slicer.profilesRoot,
      slicerKind: slicer.kind,
      machineLeaf,
      processLeaf,
      filamentLeaf,
      filamentColor,
      bedTypeName,
      nozzleType,
      nozzleVolumeType,
      enableSupport,
      infillPercent,
      tempDir,
    });

    const args = [
      '--slice', '0',
      '--outputdir', outDir,
      '--export-3mf', outName,
      '--load-settings', `${bundle.machinePath};${bundle.processPath}`,
      '--allow-newer-file',
      '--ensure-on-bed',
      '--arrange', arrange ? '1' : '0',
      '--orient', orient ? '1' : '0',
      '--load-filaments', bundle.filamentPath,
      '--load-defaultfila',
      absInput,
    ];

    const result = await new Promise((resolve, reject) => {
      const child = spawn(slicer.executable, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* noop */ }
        reject(new Error(`${slicer.displayName} slice quá thời gian (${Math.round(timeoutMs / 1000)}s).`));
      }, timeoutMs);

      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });

    if (result.code !== 0 || !fs.existsSync(absOutput)) {
      const tail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-8).join('\n');
      throw new Error(`${slicer.displayName} slice thất bại (exit ${result.code})${tail ? `:\n${tail}` : ''}`);
    }

    // Bambu Studio CLI leaves <metadata key="printer_model_id" value=""/> empty,
    // which causes the GUI Print Plate dialog to show a red (!) filament grouping warning.
    if (bundle.printerModelId) {
      try {
        patchZipTextEntry(absOutput, 'Metadata/slice_info.config', (xml) => {
          if (!/<metadata\s+key="printer_model_id"\s+value=""\s*\/>/i.test(xml)) return null;
          return xml.replace(
            /<metadata\s+key="printer_model_id"\s+value=""\s*\/>/gi,
            `<metadata key="printer_model_id" value="${bundle.printerModelId}"/>`,
          );
        });
      } catch {
        // Non-fatal: keep original CLI output if patching fails
      }
    }

    const inspection = inspect3mfFile(absOutput);
    if (!inspection.isSliced) {
      throw new Error('File .3mf xuất ra chưa có G-code (Metadata/plate_1.gcode).');
    }

    return {
      outputPath: absOutput,
      inspection,
      stdout: result.stdout,
    };
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
}

// --- Pure-Node ZIP Central Directory Reader for .3mf inspection (0 dependencies) ---

function readZipEntries(filePath) {
  const buf = fs.readFileSync(filePath);
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minEocd = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('File không phải định dạng ZIP / .3mf hợp lệ.');
  }

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const entries = new Map();

  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    entries.set(name, { name, method, compSize, uncompSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  function readEntryBuffer(entryName) {
    const e = entries.get(entryName);
    if (!e) return null;
    const lho = e.localHeaderOffset;
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) return null;
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtraLen = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + lNameLen + lExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + e.compSize);
    if (e.method === 0) return Buffer.from(compressed);
    if (e.method === 8) return zlib.inflateRawSync(compressed);
    throw new Error(`Không hỗ trợ phương thức nén ZIP ${e.method} cho ${entryName}`);
  }

  return { entries, readEntryBuffer };
}

/**
 * Inspects a .3mf / .gcode.3mf archive cleanly with zero external dependencies.
 */
function inspect3mfFile(filePath) {
  const { entries, readEntryBuffer } = readZipEntries(filePath);
  const plateEntries = [];
  for (const name of entries.keys()) {
    const m = name.match(/^Metadata\/plate_(\d+)\.gcode$/i);
    if (m) {
      plateEntries.push({ index: Number(m[1]), path: name });
    }
  }
  plateEntries.sort((a, b) => a.index - b.index);

  if (plateEntries.length === 0) {
    return {
      isSliced: false,
      plates: [],
      fileSize: fs.statSync(filePath).size,
    };
  }

  const primaryPlate = plateEntries[0];
  let md5 = '';
  const md5Buf = readEntryBuffer(`${primaryPlate.path}.md5`);
  if (md5Buf) {
    md5 = md5Buf.toString('utf8').trim().toUpperCase();
  } else {
    const gcodeBuf = readEntryBuffer(primaryPlate.path);
    if (gcodeBuf) {
      md5 = crypto.createHash('md5').update(gcodeBuf).digest('hex').toUpperCase();
    }
  }

  // Parse Metadata/slice_info.config (XML)
  let predictionSec = null;
  let weightGrams = null;
  const filaments = [];
  const sliceInfoBuf = readEntryBuffer('Metadata/slice_info.config');
  if (sliceInfoBuf) {
    const xml = sliceInfoBuf.toString('utf8');
    const predMatch = xml.match(/<metadata\s+key="prediction"\s+value="([^"]+)"/i);
    if (predMatch && Number.isFinite(Number(predMatch[1]))) {
      predictionSec = Number(predMatch[1]);
    }
    const weightMatch = xml.match(/<metadata\s+key="weight"\s+value="([^"]+)"/i);
    if (weightMatch && Number.isFinite(Number(weightMatch[1]))) {
      weightGrams = Number(weightMatch[1]);
    }
    const filRegex = /<filament\s+([^>]+?)\/?>/gi;
    let fm;
    while ((fm = filRegex.exec(xml)) !== null) {
      const attrs = fm[1];
      const getAttr = (k) => (attrs.match(new RegExp(`${k}="([^"]*)"`, 'i')) || [])[1] || '';
      const usedG = Number(getAttr('used_g'));
      if (usedG > 0 || getAttr('type')) {
        filaments.push({
          id: getAttr('id'),
          type: getAttr('type'),
          color: getAttr('color'),
          usedGrams: Number.isFinite(usedG) ? usedG : null,
        });
      }
    }
  }

  // Parse Metadata/project_settings.config (JSON)
  let printerModel = '';
  let nozzleDiameter = '';
  let bedType = '';
  let layerHeight = '';
  const projBuf = readEntryBuffer('Metadata/project_settings.config');
  if (projBuf) {
    try {
      const cfg = JSON.parse(projBuf.toString('utf8'));
      printerModel = cfg.printer_model || cfg.printer_settings_id || '';
      nozzleDiameter = Array.isArray(cfg.nozzle_diameter) ? String(cfg.nozzle_diameter[0] || '') : String(cfg.nozzle_diameter || '');
      bedType = cfg.curr_bed_type || '';
      layerHeight = cfg.layer_height ? String(cfg.layer_height) : '';
    } catch {
      // ignore
    }
  }

  return {
    isSliced: true,
    fileSize: fs.statSync(filePath).size,
    plates: plateEntries,
    primaryPlate: primaryPlate.path,
    md5,
    predictionSec,
    weightGrams,
    filaments,
    printerModel,
    nozzleDiameter,
    bedType,
    layerHeight,
  };
}

module.exports = {
  BED_TYPE_OPTIONS,
  MODEL_TO_PROFILE_PREFIX,
  discoverSlicer,
  readBambuStudioPresets,
  listProfilesForModel,
  prepareFlattenedCliBundle,
  sliceModelFile,
  inspect3mfFile,
};
