// Which websites may talk to this server. A browser tells the server where a request comes from; a page of another
// website is refused, on the routes and on the live connection, for reading and for writing.
//
// An origin is the server's own when its host is this machine: localhost, one of the machine's addresses, or one of its
// names, with any port and either scheme. The page server (Vite) and this server are two ports of one machine, and the
// page server hands on the browser's Origin and Host unchanged (changeOrigin: false in vite.config.js), so a name shows
// here behind it too. Any other origin has to be named in GLOSSY_ORIGINS. A name is never looked up: anyone can make a name of
// theirs resolve to this machine.
import os from 'node:os';
import net from 'node:net';
import { execFileSync } from 'node:child_process';

const LOCAL = new Set(['localhost', '::1', '127.0.0.1', '0.0.0.0', '::']);
const LONGEST = 100;                                                  // characters of a caller's text in a reason, which goes into the log
const shown = (text) => { const t = text.replace(/[^\x20-\x7e]/g, '?'); return t.length > LONGEST ? `${t.slice(0, LONGEST)}...` : t; };
/** The scheme, host and port in a caller's header. Free text is not repeated: people and agents read the log. */
const site = (text) => { try { const u = new URL(text); if (/^https?:$/.test(u.protocol)) return shown(u.origin); } catch {} return null; };
const bare = (hostname) => hostname.replace(/^\[|\]$/g, '');         // URL writes an IPv6 address in brackets

/** The names of this machine: its host name, whole and short, and the name it announces on the local network (`.local`). */
export function machineNames() {
  const names = [os.hostname()];
  if (process.platform === 'darwin') {                                 // macOS may announce another name than its host name
    try { names.push(execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch {}
  }
  return new Set(names.filter(Boolean).map((n) => n.toLowerCase()).flatMap((n) => { const short = n.split('.')[0]; return [n, short, `${short}.local`]; }));
}

/** GLOSSY_ORIGINS: origins with commas between them, such as `https://glossy.example.org`. `bad` holds the entries that are not one. */
export function parseOrigins(text) {
  const origins = new Set(), bad = [];
  for (const entry of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    let url = null;
    try { url = new URL(entry); } catch {}
    if (url && /^https?:$/.test(url.protocol) && !url.hostname.includes('*')) origins.add(url.origin); else bad.push(entry);
  }
  return { origins, bad };
}

/** refusal(req) is null for a request the server answers, else the reason; known(origin) judges an Origin header alone. */
export function createOriginCheck({ named = new Set(), names = machineNames(), interfaces = os.networkInterfaces } = {}) {
  const namedHosts = new Set([...named].map((o) => new URL(o).hostname));
  // the addresses are read for each request, so a new address of the machine counts at once
  const addresses = () => { try { return Object.values(interfaces()).flat().map((a) => a.address.split('%')[0]); } catch { return []; } };   // a system that cannot list them must not end the process
  const ownHost = (host) => LOCAL.has(host) || host.endsWith('.localhost') || names.has(host)
    || (net.isIP(host) > 0 && addresses().includes(host));
  const known = (origin) => {
    let url;
    try { url = new URL(origin); } catch { return false; }             // also "null", which a sandboxed frame and a local file send
    return /^https?:$/.test(url.protocol) && (named.has(url.origin) || ownHost(bare(url.hostname)));
  };
  // A page under a made-up name that resolves here is of one origin with this server, and a browser then sends no Origin
  // with a GET. Only the Host header shows the name. An address in Host cannot be made up that way.
  const knownHost = (header) => {
    if (!header) return true;
    let hostname;
    try { ({ hostname } = new URL(`http://${header}`)); } catch { return false; }
    return net.isIP(bare(hostname)) > 0 || ownHost(bare(hostname)) || namedHosts.has(hostname);
  };
  const refusal = ({ headers, method }) => {
    if (!knownHost(headers.host)) {
      const s = site(`http://${headers.host}`);
      return s ? `the host ${s.slice('http://'.length)} is not one this server knows` : 'the Host header is not an address';
    }
    if (headers.origin !== undefined) {
      if (known(headers.origin)) return null;
      const s = headers.origin === 'null' ? 'null' : site(headers.origin);
      return s ? `the origin ${s} is not one this server knows` : 'the Origin header is not the address of a website';
    }
    // No Origin: a program, the page's own GET, or something another website embeds (a sound, a picture, a script, a
    // frame). The browser marks the last kind in Sec-Fetch-Site. A link that opens in a tab of its own stays allowed.
    if (!['cross-site', 'same-site'].includes(headers['sec-fetch-site'])) return null;
    if (method === 'GET' && headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] === 'document') return null;
    return known(headers.referer) ? null : 'another website embeds this address';
  };
  return { known, refusal };
}
