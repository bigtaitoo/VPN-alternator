'use strict';

const dns = require('dns').promises;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$|^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

function isValidOctets(parts) {
  return parts.every((p) => {
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function parseTargetInput(raw) {
  const value = String(raw || '').trim();
  if (!value) {
    return { ok: false, error: '目標不可為空' };
  }

  const cidrMatch = value.match(CIDR_RE);
  if (cidrMatch) {
    const octets = cidrMatch.slice(1, 5);
    const prefix = Number(cidrMatch[5]);
    if (!isValidOctets(octets) || prefix < 0 || prefix > 32) {
      return { ok: false, error: `無效的 CIDR 網段：${value}` };
    }
    return {
      ok: true,
      value,
      normalized: `${octets.map(Number).join('.')}/${prefix}`,
      type: 'cidr',
    };
  }

  const ipMatch = value.match(IPV4_RE);
  if (ipMatch) {
    const octets = ipMatch.slice(1, 5);
    if (!isValidOctets(octets)) {
      return { ok: false, error: `無效的 IPv4 位址：${value}` };
    }
    const cleanIp = octets.map(Number).join('.');
    return {
      ok: true,
      value: cleanIp,
      normalized: `${cleanIp}/32`,
      type: 'ip',
    };
  }

  const host = value
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/^[^@]+@/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
    .toLowerCase();

  const hostIpMatch = host.match(IPV4_RE);
  if (hostIpMatch && isValidOctets(hostIpMatch.slice(1, 5))) {
    const cleanIp = hostIpMatch.slice(1, 5).map(Number).join('.');
    return {
      ok: true,
      value: cleanIp,
      normalized: `${cleanIp}/32`,
      type: 'ip',
    };
  }

  if (!host || !HOSTNAME_RE.test(host)) {
    return { ok: false, error: `無法識別的 IP 或網址格式：${value}` };
  }

  return {
    ok: true,
    value: host,
    normalized: host,
    type: 'domain',
  };
}

async function resolveTargetPreview(rawTarget, dnsServers = []) {
  const parsed = parseTargetInput(rawTarget);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  if (parsed.type === 'ip' || parsed.type === 'cidr') {
    return {
      ok: true,
      type: parsed.type,
      target: parsed.value,
      prefixes: [parsed.normalized],
      ips: [parsed.normalized],
    };
  }

  const host = parsed.normalized;
  const ips = [];

  if (Array.isArray(dnsServers) && dnsServers.length > 0) {
    const resolver = new dns.Resolver();
    try {
      resolver.setServers(dnsServers.filter(Boolean));
      const res = await resolver.resolve4(host);
      if (Array.isArray(res)) ips.push(...res);
    } catch {
      // 退回系統預設 DNS
    }
  }

  if (ips.length === 0) {
    try {
      const res = await dns.resolve4(host);
      if (Array.isArray(res)) ips.push(...res);
    } catch {
      try {
        const lookup = await dns.lookup(host, { family: 4, all: true });
        if (Array.isArray(lookup)) {
          ips.push(...lookup.map((item) => item.address));
        }
      } catch (err) {
        return {
          ok: false,
          type: 'domain',
          target: host,
          error: `無法解析網域 ${host}：${err.code || err.message}`,
        };
      }
    }
  }

  const uniqueIps = [...new Set(ips.filter((ip) => IPV4_RE.test(ip)))];
  return {
    ok: uniqueIps.length > 0,
    type: 'domain',
    target: host,
    ips: uniqueIps,
    prefixes: uniqueIps.map((ip) => `${ip}/32`),
    error: uniqueIps.length === 0 ? `查無 ${host} 的 IPv4 紀錄` : undefined,
  };
}

module.exports = {
  parseTargetInput,
  resolveTargetPreview,
  IPV4_RE,
  CIDR_RE,
};
