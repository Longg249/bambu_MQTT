'use strict';

const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const { normalizeModelCode } = require('./bambuMqtt');

/**
 * Determines exact FTPS upload path and MQTT project_file URL per Bambu Lab model family.
 * - A1 / A1 Mini: SD root `/<name>`, `file:///sdcard/<name>`
 * - H2 series: SD root `/<name>`, `ftp:///<name>`
 * - P2S: `/cache/<name>`, `ftp:///cache/<name>`
 * - P1 / X1 series: `/cache/<name>`, `file:///sdcard/cache/<name>`
 */
function resolveRemotePrintTarget(modelCode, serial, localFilePath) {
  const model = normalizeModelCode(modelCode);
  const rawBase = path.basename(localFilePath)
    .replace(/\.gcode\.3mf\.gcode\.3mf$/i, '.gcode.3mf')
    .replace(/[^\w.\-() ]+/g, '_');
  const remoteFileName = rawBase.toLowerCase().endsWith('.3mf') ? rawBase : `${rawBase}.gcode.3mf`;

  const isH2 = ['h2d', 'h2dpro', 'h2s', 'h2c'].includes(model);
  const isP2S = model === 'p2s' || String(serial || '').startsWith('22E');
  const isA1 = model === 'a1' || model === 'a1mini';
  const usesH2ProjectFile = isH2 || isP2S;

  const remoteProjectPath = isH2 || isA1 ? remoteFileName : `cache/${remoteFileName}`;
  const remoteUploadPath = `/${remoteProjectPath}`;
  const projectUrl = usesH2ProjectFile
    ? `ftp:///${remoteProjectPath}`
    : `file:///sdcard/${remoteProjectPath}`;

  return {
    model,
    remoteFileName,
    remoteProjectPath,
    remoteUploadPath,
    projectUrl,
    usesH2ProjectFile,
  };
}

/**
 * Pure-Node Implicit FTPS (TLS port 990) uploader with TLS session reuse for Bambu Lab printers.
 * Supports progress callback: onProgress(sentBytes, totalBytes).
 */
function uploadFileFtps({ host, token, localPath, remotePath, onProgress, timeoutMs = 120000 }) {
  return new Promise((resolve, reject) => {
    if (!host || !token) {
      reject(new Error('Thiếu IP LAN hoặc LAN Access Code để upload FTPS.'));
      return;
    }
    if (!fs.existsSync(localPath)) {
      reject(new Error(`Không tìm thấy file: ${localPath}`));
      return;
    }

    const totalBytes = fs.statSync(localPath).size;
    let settled = false;
    let control = null;
    let dataSock = null;
    let lineBuffer = '';
    let pendingReply = null;
    const replyQueue = [];
    let multiLineCode = null;
    let multiLineLines = [];

    const cleanup = () => {
      clearTimeout(overallTimer);
      if (dataSock) {
        dataSock.removeAllListeners();
        try { dataSock.destroy(); } catch { /* noop */ }
        dataSock = null;
      }
      if (control) {
        control.removeAllListeners();
        try { control.destroy(); } catch { /* noop */ }
        control = null;
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const succeed = (info) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(info);
    };

    const overallTimer = setTimeout(() => {
      fail(new Error(`Upload FTPS quá thời gian chờ (${Math.round(timeoutMs / 1000)}s).`));
    }, timeoutMs);

    function deliverReply(reply) {
      if (pendingReply) {
        const p = pendingReply;
        pendingReply = null;
        p.resolve(reply);
      } else {
        replyQueue.push(reply);
      }
    }

    function waitReply(cmdTimeoutMs = 15000) {
      if (replyQueue.length > 0) {
        return Promise.resolve(replyQueue.shift());
      }
      return new Promise((res, rej) => {
        const t = setTimeout(() => {
          pendingReply = null;
          rej(new Error('FTPS server không phản hồi kịp thời.'));
        }, cmdTimeoutMs);
        pendingReply = {
          resolve: (val) => { clearTimeout(t); res(val); },
          reject: (err) => { clearTimeout(t); rej(err); },
        };
      });
    }

    function sendCmd(cmd, cmdTimeoutMs = 15000) {
      const p = waitReply(cmdTimeoutMs);
      control.write(`${cmd}\r\n`);
      return p;
    }

    function handleLine(line) {
      if (!line) return;
      if (multiLineCode) {
        multiLineLines.push(line);
        if (line.startsWith(`${multiLineCode} `) || line === multiLineCode) {
          const code = Number(multiLineCode);
          const text = multiLineLines.join('\n');
          multiLineCode = null;
          multiLineLines = [];
          deliverReply({ code, text });
        }
        return;
      }

      const m = line.match(/^(\d{3})(?:([ -])(.*))?$/);
      if (!m) return;
      const code = Number(m[1]);
      if (m[2] === '-') {
        multiLineCode = m[1];
        multiLineLines = [line];
        return;
      }
      deliverReply({ code, text: line });
    }

    control = tls.connect({
      host: String(host).trim(),
      port: 990,
      rejectUnauthorized: false,
      timeout: 12000,
    });

    control.on('data', (chunk) => {
      lineBuffer += chunk.toString('utf8');
      let idx;
      while ((idx = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, idx).replace(/\r$/, '');
        lineBuffer = lineBuffer.slice(idx + 1);
        handleLine(line);
      }
    });

    control.on('error', (err) => {
      const code = err && err.code ? err.code : '';
      if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT') {
        fail(new Error(`Không kết nối được FTPS tới ${host}:990 (kiểm tra máy in đang bật và cùng mạng LAN).`));
      } else {
        fail(new Error(`Lỗi FTPS: ${err.message}`));
      }
    });

    control.on('timeout', () => {
      fail(new Error(`Quá thời gian kết nối FTPS tới ${host}:990.`));
    });

    control.on('secureConnect', async () => {
      try {
        control.setTimeout(0);
        const greeting = await waitReply(10000);
        if (greeting.code !== 220) {
          throw new Error(`FTPS phản hồi không hợp lệ: ${greeting.text}`);
        }

        const userRes = await sendCmd('USER bblp');
        if (userRes.code !== 331 && userRes.code !== 230) {
          throw new Error(`FTPS USER bị từ chối: ${userRes.text}`);
        }

        if (userRes.code === 331) {
          const passRes = await sendCmd(`PASS ${String(token).trim()}`);
          if (passRes.code !== 230) {
            throw new Error(`Sai LAN Access Code khi đăng nhập FTPS (${passRes.text})`);
          }
        }

        await sendCmd('PBSZ 0');
        await sendCmd('PROT P');
        const typeRes = await sendCmd('TYPE I');
        if (typeRes.code !== 200) {
          throw new Error(`FTPS TYPE I lỗi: ${typeRes.text}`);
        }

        const pasvRes = await sendCmd('PASV');
        if (pasvRes.code !== 227) {
          throw new Error(`FTPS PASV lỗi: ${pasvRes.text}`);
        }
        const pm = pasvRes.text.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
        if (!pm) {
          throw new Error(`Không đọc được cổng PASV từ: ${pasvRes.text}`);
        }
        const pasvPort = Number(pm[5]) * 256 + Number(pm[6]);

        // Open TLS data socket reusing control channel TLS session (required by Bambu vsftpd)
        const tlsSession = typeof control.getSession === 'function' ? control.getSession() : undefined;
        const dataConnectPromise = new Promise((res, rej) => {
          const ds = tls.connect({
            host: String(host).trim(),
            port: pasvPort,
            rejectUnauthorized: false,
            session: tlsSession,
            timeout: 15000,
          });
          dataSock = ds;
          ds.once('secureConnect', () => {
            ds.setTimeout(0);
            res(ds);
          });
          ds.once('error', rej);
          ds.once('timeout', () => rej(new Error(`Không mở được kênh dữ liệu FTPS cổng ${pasvPort}.`)));
        });

        const storPromise = sendCmd(`STOR ${remotePath}`, 30000);
        const ds = await dataConnectPromise;
        const storReply = await storPromise;
        if (storReply.code !== 150 && storReply.code !== 125) {
          throw new Error(`FTPS STOR bị từ chối (${storReply.text})`);
        }

        // Stream file bytes over TLS data channel
        const doneReplyPromise = waitReply(60000);
        await new Promise((res, rej) => {
          const rs = fs.createReadStream(localPath, { highWaterMark: 64 * 1024 });
          let sent = 0;
          rs.on('data', (chunk) => {
            sent += chunk.length;
            if (typeof onProgress === 'function') {
              onProgress(sent, totalBytes);
            }
          });
          rs.on('error', rej);
          ds.on('error', rej);
          ds.on('finish', res);
          rs.pipe(ds);
        });

        const finalReply = await doneReplyPromise;
        if (finalReply.code !== 226 && finalReply.code !== 250) {
          throw new Error(`Upload FTPS chưa hoàn tất (${finalReply.text})`);
        }

        try { control.write('QUIT\r\n'); } catch { /* noop */ }
        succeed({ remotePath, bytesUploaded: totalBytes });
      } catch (err) {
        fail(err);
      }
    });
  });
}

/**
 * Builds the exact Bambu Lab MQTT `project_file` payload for the target model.
 */
function buildProjectFileCommand({
  target,
  plateInternalPath = 'Metadata/plate_1.gcode',
  md5 = '',
  bedType = 'textured_plate',
  bedLeveling = true,
  flowCali = true,
  vibrationCali = false,
  layerInspect = false,
  timelapse = false,
  useAms = false,
  amsSlot = 0,
}) {
  const subtaskName = target.remoteFileName.replace(/\.gcode\.3mf$/i, '').replace(/\.3mf$/i, '');
  const trayVal = useAms ? Math.max(0, Number(amsSlot) || 0) : 254;
  const amsMapping = target.usesH2ProjectFile
    ? [trayVal]
    : [trayVal, -1, -1, -1, -1];

  const b = (v) => (v ? 1 : 0);

  if (target.usesH2ProjectFile) {
    const submissionId = String(Date.now() & 0x7fffffff);
    return {
      print: {
        sequence_id: '0',
        command: 'project_file',
        param: plateInternalPath,
        url: target.projectUrl,
        file: target.remoteFileName,
        md5,
        bed_type: bedType || 'auto',
        timelapse: b(timelapse),
        bed_leveling: b(bedLeveling),
        auto_bed_leveling: bedLeveling ? 1 : 0,
        flow_cali: b(flowCali),
        vibration_cali: b(vibrationCali),
        layer_inspect: b(layerInspect),
        use_ams: Boolean(useAms),
        cfg: '0',
        extrude_cali_flag: 0,
        subtask_name: subtaskName,
        profile_id: '0',
        project_id: submissionId,
        subtask_id: submissionId,
        task_id: submissionId,
        ams_mapping: amsMapping,
      },
    };
  }

  return {
    print: {
      command: 'project_file',
      param: plateInternalPath,
      url: target.projectUrl,
      subtask_name: subtaskName,
      md5,
      flow_cali: Boolean(flowCali),
      layer_inspect: Boolean(layerInspect),
      vibration_cali: Boolean(vibrationCali),
      bed_leveling: Boolean(bedLeveling),
      bed_type: bedType || 'textured_plate',
      timelapse: Boolean(timelapse),
      use_ams: Boolean(useAms),
      ams_mapping: amsMapping,
      profile_id: '0',
      project_id: '0',
      sequence_id: '0',
      subtask_id: '0',
      task_id: '0',
    },
  };
}

/**
 * Checks whether an HMS array contains Bambu's firmware authorization rejection (0500-0500-0001-0007).
 */
function hasAuthControlRejection(hmsList) {
  if (!Array.isArray(hmsList)) return false;
  return hmsList.some((h) => {
    const attr = Number(h.attr || 0).toString(16).padStart(8, '0').toUpperCase();
    const code = Number(h.code || 0).toString(16).padStart(8, '0').toUpperCase();
    return attr === '05000500' && code === '00010007';
  });
}

module.exports = {
  resolveRemotePrintTarget,
  uploadFileFtps,
  buildProjectFileCommand,
  hasAuthControlRejection,
};
