'use strict';

const https = require('node:https');

const CLOUD_REGIONS = {
  global: {
    id: 'global',
    label: 'Global (Quốc tế)',
    apiBase: 'https://api.bambulab.com',
    webBase: 'https://bambulab.com',
    mqttHost: 'us.mqtt.bambulab.com',
  },
  cn: {
    id: 'cn',
    label: 'China (Trung Quốc)',
    apiBase: 'https://api.bambulab.cn',
    webBase: 'https://bambulab.cn',
    mqttHost: 'cn.mqtt.bambulab.com',
  },
};

function normalizeRegion(region) {
  const r = String(region || 'global').trim().toLowerCase();
  return r === 'cn' || r === 'china' ? 'cn' : 'global';
}

function getRegionInfo(region) {
  return CLOUD_REGIONS[normalizeRegion(region)];
}

function getCloudMqttHost(region) {
  return getRegionInfo(region).mqttHost;
}

function buildHeaders(extra = {}) {
  return {
    'User-Agent': 'bambu-printer-statusbar/1.2.0',
    'X-BBL-Client-Name': 'bambu-printer-statusbar',
    'X-BBL-Client-Type': 'ide-extension',
    'X-BBL-Client-Version': '01.02.00.00',
    'X-BBL-Language': 'en-US',
    'X-BBL-OS-Type': process.platform,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...extra,
  };
}

function httpsJsonRequest(urlString, { method = 'GET', headers = {}, body = null, timeoutMs = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const payload = body !== null && body !== undefined
      ? (typeof body === 'string' ? body : JSON.stringify(body))
      : null;

    const reqHeaders = buildHeaders(headers);
    if (payload !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }

    const req = https.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            text,
            json,
          });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Quá thời gian chờ phản hồi từ Bambu Cloud'));
    });
    req.on('error', (err) => reject(err));

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function isCloudflareBlock(res) {
  if (!res) return false;
  if (res.status !== 403 && res.status !== 429) return false;
  const lower = String(res.text || '').toLowerCase();
  return lower.includes('cloudflare') || lower.includes('cf-ray') || lower.includes('just a moment');
}

/**
 * Extracts MQTT username (`u_<uid>`) from a Bambu Cloud JWT accessToken without verifying signature.
 * Returns null if token is not a JWT or does not carry `username`/`uid`.
 */
function extractUsernameFromToken(accessToken) {
  const raw = String(accessToken || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (payload && typeof payload.username === 'string' && payload.username.trim()) {
      return payload.username.trim();
    }
    if (payload && (typeof payload.uid === 'string' || typeof payload.uid === 'number')) {
      const uidStr = String(payload.uid).trim();
      return uidStr.startsWith('u_') ? uidStr : `u_${uidStr}`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fallback: fetches numeric uid via Bambu preference API and returns `u_<uid>`.
 */
async function fetchCloudUsername(accessToken, region = 'global') {
  const fromJwt = extractUsernameFromToken(accessToken);
  if (fromJwt) return fromJwt;

  const { apiBase } = getRegionInfo(region);
  const res = await httpsJsonRequest(`${apiBase}/v1/design-user-service/my/preference`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${String(accessToken).trim()}` },
  });

  if (isCloudflareBlock(res)) {
    throw new Error('Bambu Cloud đang chặn yêu cầu (Cloudflare 403).');
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('Access Token không hợp lệ hoặc đã hết hạn.');
  }
  if (res.status !== 200 || !res.json) {
    throw new Error(`Không lấy được thông tin tài khoản Bambu Cloud (HTTP ${res.status}).`);
  }
  const uid = res.json.uid || (res.json.data && res.json.data.uid);
  if (!uid) {
    throw new Error('Không tìm thấy UID trong phản hồi Bambu Cloud.');
  }
  const uidStr = String(uid).trim();
  return uidStr.startsWith('u_') ? uidStr : `u_${uidStr}`;
}

async function sendEmailCode(email, region = 'global') {
  const { apiBase } = getRegionInfo(region);
  const res = await httpsJsonRequest(`${apiBase}/v1/user-service/user/sendemail/code`, {
    method: 'POST',
    body: { email: String(email).trim(), type: 'codeLogin' },
  });
  if (isCloudflareBlock(res)) {
    return { ok: false, status: 'cloudflare', message: 'Bambu Cloud đang chặn yêu cầu từ mạng này (Cloudflare).' };
  }
  if (res.status >= 200 && res.status < 300) {
    return { ok: true };
  }
  return {
    ok: false,
    status: 'error',
    message: (res.json && (res.json.message || res.json.error)) || `Không gửi được mã xác thực email (HTTP ${res.status})`,
  };
}

/**
 * Phase 1: Login with Bambu Cloud email & password.
 * Returns { status: 'ok'|'verify_code'|'tfa'|'cloudflare'|'error', ... }
 */
async function loginWithPassword(email, password, region = 'global') {
  const { apiBase } = getRegionInfo(region);
  const res = await httpsJsonRequest(`${apiBase}/v1/user-service/user/login`, {
    method: 'POST',
    body: {
      account: String(email).trim(),
      password: String(password),
      apiError: '',
    },
  });

  if (isCloudflareBlock(res)) {
    return {
      status: 'cloudflare',
      message: 'Bambu Cloud đang chặn đăng nhập tự động (Cloudflare). Bạn có thể chọn nhập trực tiếp Cloud Access Token.',
    };
  }

  if (res.status === 400) {
    const rawMsg = (res.json && (res.json.error || res.json.message)) || res.text || '';
    if (/incorrect password|password/i.test(rawMsg)) {
      return { status: 'error', message: 'Sai email hoặc mật khẩu Bambu Lab.' };
    }
    return { status: 'error', message: rawMsg || 'Đăng nhập bị từ chối (HTTP 400).' };
  }

  if (res.status !== 200 || !res.json) {
    return { status: 'error', message: `Lỗi đăng nhập Bambu Cloud (HTTP ${res.status}).` };
  }

  const data = res.json;
  if (data.accessToken) {
    const username = await fetchCloudUsername(data.accessToken, region);
    return { status: 'ok', accessToken: data.accessToken, username };
  }

  if (data.loginType === 'verifyCode') {
    // Request email verification code automatically so user receives it right away
    const codeRes = await sendEmailCode(email, region);
    if (!codeRes.ok && codeRes.status === 'cloudflare') {
      return codeRes;
    }
    return {
      status: 'verify_code',
      message: 'Bambu Lab đã gửi mã xác thực 6 số về email của bạn.',
    };
  }

  if (data.loginType === 'tfa' && data.tfaKey) {
    return {
      status: 'tfa',
      tfaKey: data.tfaKey,
      message: 'Tài khoản bật xác thực 2 bước (2FA / Authenticator).',
    };
  }

  return {
    status: 'error',
    message: data.message || data.error || `Phản hồi đăng nhập không xác định (loginType=${data.loginType || 'none'}).`,
  };
}

/**
 * Phase 2A: Complete login using 6-digit email verification code.
 */
async function loginWithVerifyCode(email, code, region = 'global') {
  const { apiBase } = getRegionInfo(region);
  const res = await httpsJsonRequest(`${apiBase}/v1/user-service/user/login`, {
    method: 'POST',
    body: {
      account: String(email).trim(),
      code: String(code).trim(),
    },
  });

  if (isCloudflareBlock(res)) {
    return { status: 'cloudflare', message: 'Bambu Cloud đang chặn yêu cầu (Cloudflare).' };
  }

  if (res.status === 400 && res.json) {
    if (res.json.code === 1) {
      return { status: 'expired', message: 'Mã xác thực đã hết hạn. Vui lòng gửi lại mã mới.' };
    }
    if (res.json.code === 2) {
      return { status: 'incorrect', message: 'Mã xác thực không đúng. Vui lòng kiểm tra lại.' };
    }
    return { status: 'error', message: res.json.message || res.json.error || 'Mã xác thực bị từ chối.' };
  }

  if (res.status !== 200 || !res.json || !res.json.accessToken) {
    return { status: 'error', message: `Xác thực mã thất bại (HTTP ${res.status}).` };
  }

  const accessToken = res.json.accessToken;
  const username = await fetchCloudUsername(accessToken, region);
  return { status: 'ok', accessToken, username };
}

/**
 * Phase 2B: Complete login using 6-digit TOTP 2FA code.
 */
async function loginWithTfaCode(tfaKey, tfaCode, region = 'global') {
  const { webBase } = getRegionInfo(region);
  // Obtain CSRF cookie if provided by web endpoint
  let cookieHeader = '';
  try {
    const csrfRes = await httpsJsonRequest(`${webBase}/api/csrf`, { method: 'GET' });
    const setCookies = csrfRes.headers['set-cookie'];
    if (Array.isArray(setCookies) && setCookies.length > 0) {
      cookieHeader = setCookies.map((c) => String(c).split(';')[0]).join('; ');
    }
  } catch {
    // Proceed without CSRF cookie if endpoint unavailable
  }

  const headers = {};
  if (cookieHeader) headers.Cookie = cookieHeader;

  const res = await httpsJsonRequest(`${webBase}/api/sign-in/tfa`, {
    method: 'POST',
    headers,
    body: { tfaKey: String(tfaKey), tfaCode: String(tfaCode).trim() },
  });

  if (isCloudflareBlock(res)) {
    return { status: 'cloudflare', message: 'Bambu Cloud đang chặn xác thực 2FA qua API (Cloudflare). Hãy thử nhập trực tiếp Cloud Access Token.' };
  }

  // Bambu may return token in Set-Cookie (`token=...`) or JSON body (`accessToken`)
  let accessToken = res.json && res.json.accessToken ? res.json.accessToken : '';
  if (!accessToken && Array.isArray(res.headers['set-cookie'])) {
    for (const c of res.headers['set-cookie']) {
      const m = String(c).match(/(?:^|;\s*)token=([^;]+)/);
      if (m && m[1]) {
        accessToken = m[1].trim();
        break;
      }
    }
  }

  if (res.status !== 200 || !accessToken) {
    const msg = (res.json && (res.json.message || res.json.error)) || `Xác thực 2FA thất bại (HTTP ${res.status}).`;
    return { status: 'error', message: msg };
  }

  const username = await fetchCloudUsername(accessToken, region);
  return { status: 'ok', accessToken, username };
}

/**
 * Fetches printers bound to the authenticated Bambu Cloud account.
 * Returns normalized list: [{ serial, name, model, online, printStatus, accessCode }]
 */
async function fetchCloudDevices(accessToken, region = 'global') {
  const { apiBase } = getRegionInfo(region);
  const res = await httpsJsonRequest(`${apiBase}/v1/iot-service/api/user/bind`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${String(accessToken).trim()}` },
  });

  if (isCloudflareBlock(res)) {
    throw new Error('Bambu Cloud đang chặn truy vấn danh sách máy in (Cloudflare).');
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('Token Bambu Cloud không hợp lệ hoặc đã hết hạn.');
  }
  if (res.status !== 200 || !res.json || !Array.isArray(res.json.devices)) {
    throw new Error(`Không lấy được danh sách máy in từ Bambu Cloud (HTTP ${res.status}).`);
  }

  return res.json.devices
    .filter((d) => d && d.dev_id)
    .map((d) => ({
      serial: String(d.dev_id).trim(),
      name: String(d.name || '').trim(),
      model: String(d.dev_product_name || d.dev_model_name || '').trim(),
      online: Boolean(d.online),
      printStatus: String(d.print_status || '').trim(),
      accessCode: String(d.dev_access_code || '').trim(),
    }));
}

module.exports = {
  CLOUD_REGIONS,
  normalizeRegion,
  getRegionInfo,
  getCloudMqttHost,
  extractUsernameFromToken,
  fetchCloudUsername,
  sendEmailCode,
  loginWithPassword,
  loginWithVerifyCode,
  loginWithTfaCode,
  fetchCloudDevices,
};
