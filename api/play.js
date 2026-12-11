'use strict';
const L = require('./_lib');

const DEVICE_TTL = 120; // seconds; client heartbeats every 60 s

// Subtle watermark (default). Nothing jumps around: a tiny, faint code in
// the corner, a near-invisible ID mid-frame that shows up when a recording's
// brightness/contrast is pushed, and "ghost" marks that flash for about a
// second at a random spot, then hide for 20-45 seconds. Each member's corner
// position and flash timing are derived from their ID, so even a cropped or
// blurred copy carries a pattern that points back to one account.
// WATERMARK_MODE=bold brings back the old, obvious layout.
function subtle(code, handle, uid, psid, stamp, color) {
  let n = 0;
  for (const ch of String(uid)) n = (n * 31 + ch.charCodeAt(0)) % 100003;
  const at = (text, x, y, size, alpha) => ({ type: 'text', text: text, color: color,
    size: String(size), alpha: String(alpha), x: String(x), y: String(y) });
  const ghost = (text, size, alpha, show, hide) => ({ type: 'rtext', text: text, color: color,
    size: String(size), alpha: String(alpha), interval: String(show), skip: String(hide) });
  return [
    at(code, 10 + (n % 9) * 5, 8 + (n % 7) * 4, 11, 0.22),
    at(String(uid), 180 + (n % 13) * 15, 120 + (n % 11) * 12, 10, 0.08),
    // sturdy layer: big and clear enough to survive re-compression, resizing
    // and phone recording, but only on screen for about a second at a time
    ghost(code, 22, 0.36, 1200, 21000 + (n % 9) * 1000),
    ghost('@' + handle, 19, 0.34, 1200, 29000 + (n % 7) * 1000),
    ghost('S-' + psid + ' \u00b7 ' + stamp, 18, 0.32, 1500, 37000 + (n % 5) * 1000),
    ghost(code, 20, 0.07, 30000, 1000),
    // one more short, small flash about once a minute, to be masked by hand
    // (kept small and rare so it never gets in the way of a chart)
    ghost(code + ' \u00b7 ' + String(uid).slice(-6), 13, 0.2, 1000, 52000 + (n % 13) * 1000),
    // hidden layers: too faint to notice, brought out by Admin > Forensics
    ghost(code + ' ' + uid + ' S-' + psid + ' ' + stamp, 15, 0.035, 45000, 500),
    at(code + ' S-' + psid, 330 + (n % 17) * 9, 200 + (n % 13) * 9, 13, 0.04)
  ].concat(lattice(code, uid, n));
}
// Against AI watermark removal (DaVinci Resolve object removal, inpainting
// tools): those fill a mark with pixels from nearby frames where the spot is
// clean. Moving marks give them that clean footage; marks that never move
// don't. So: a faint grid of the member's code over the whole picture, in
// light and dark (shows on any chart), at spots unique to this member.
// Removing it means repainting most of the frame, which smears the content.
// WATERMARK_LATTICE=0 turns it off; WATERMARK_LATTICE_ALPHA sets how faint.
function lattice(code, uid, n) {
  if (L.env('WATERMARK_LATTICE', '1') === '0') return [];
  // faint enough to read charts through, strong enough to survive re-encoding
  const alpha = Math.min(0.3, Math.max(0.02,
    parseFloat(L.env('WATERMARK_LATTICE_ALPHA', '0.045')) || 0.045));
  const tag = code + ' ' + String(uid).slice(-4);
  const out = [];
  const h = require('crypto').createHash('sha256').update('grid:' + uid).digest();
  const jx = h[0] % 150, jy = h[1] % 100, sh = h[2] % 160;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const light = (r + c + h[3]) % 2 === 0;
      out.push({ type: 'text', text: tag, color: light ? '0xD8D8D8' : '0x2E2E2E',
        size: String(12 + ((h[4] + r * 3 + c) % 2)), alpha: String(alpha),
        x: String(30 + c * 330 + jx + (r % 2) * sh),
        y: String(50 + r * 170 + jy + (c % 2) * 30) });
    }
  }
  return out;
}

// The computer, as every browser on it reports it. base: operating system,
// screen, sharpness, colour depth, time zone; gpu: graphics card (model only).
function machine(h, req) {
  if (!h || typeof h !== 'object') return null;
  const ua = String(req.headers['user-agent'] || '');
  const os = /Windows/.test(ua) ? 'win' : /Mac OS X|Macintosh/.test(ua) ? 'mac' :
    /CrOS/.test(ua) ? 'cros' : /Linux/.test(ua) ? 'linux' : 'other';
  const n = v => Math.max(0, Math.min(100000, parseInt(v, 10) || 0));
  const w = n(h.sw), hh = n(h.sh);
  if (!w || !hh) return null;
  const base = [os, Math.max(w, hh) + 'x' + Math.min(w, hh), n(h.dpr), n(h.cd),
    String(h.tz || '').slice(0, 40)].join('|');
  const gpu = String(h.gpu || '').toLowerCase()
    .replace(/\(0x[0-9a-f]+\)/g, '').replace(/direct3d.*$|vs_\d.*$|opengl.*$|metal.*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\b(angle|google|inc)\b/g, '').trim().slice(0, 80);
  return { base, gpu };
}

module.exports = async function (req, res) {
  if (!L.guard(req, res, ['POST'])) return;
  try {
    const b = await L.readBody(req);
    // Heartbeats use the cached role check; anything that grants or records
    // playback re-checks Discord roles right now.
    const s = await L.requireMember(req, res, { fresh: !b.beat });
    if (!s) return;
    if (!s.admin) {
      const ag = await L.agreement(s.uid);
      const rv = L.rulesOf(await L.loadContent()).v;
      if (!ag || ag.v !== rv) return L.json(res, 403, { error: 'agree' });
    }
    if (!L.browserOk(req)) {
      if (L.embeddedBrowser(req)) {
        await L.alert('embedded-browser', s, String(req.headers['sec-ch-ua'] || '').slice(0, 120), req);
      } else await L.alert('browser', s, 'play from non-Chrome UA', req);
      return L.json(res, 403, { error: 'browser' });
    }

    // ---- mark a lecture completed ----
    if (b.action === 'complete') {
      if (!(await L.rateLimit('done:' + s.uid, 60, 600))) return L.json(res, 429, { error: 'slow' });
      const c0 = await L.loadContent();
      const it0 = c0.items.find(x => x.id === b.id);
      if (!it0 || it0.kind !== 'lecture' || it0.status !== 'ready') {
        return L.json(res, 404, { error: 'not_found' });
      }
      const dk0 = L.K('done:' + s.uid);
      const done0 = (await L.kv('SMEMBERS', dk0)) || [];
      const free = s.admin || await L.isUnlocked(s.uid);
      const lu0 = free ? [] : await L.lectureUnlocks(s.uid);
      if (!free && !L.lectureOpen(c0, it0.id, done0, lu0)) return L.json(res, 403, { error: 'locked' });
      const started = Number(await L.kv('GET', L.K('start:' + s.uid + ':' + it0.id)));
      if (!started) return L.json(res, 409, { error: 'not_started' });
      await L.recordWatched(s.uid, it0, b.w);
      // done only when 90% of it actually played (any speed). Lectures with
      // no known length fall back to having been open for most of it.
      if (!free) {
        if (it0.length > 0) {
          if (!(await L.watchedEnough(s.uid, it0))) {
            return L.json(res, 409, { error: 'too_soon' });
          }
        } else {
          const left = started + 60000 - Date.now();
          if (left > 0) return L.json(res, 409, { error: 'too_soon', wait: Math.ceil(left / 1000) });
        }
      }
      await L.kv('SADD', dk0, it0.id);
      return L.json(res, 200, { ok: true, done: (await L.kv('SMEMBERS', dk0)) || [] });
    }

    const device = String(b.device || '');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(device)) return L.json(res, 400, { error: 'device' });

    // ---- one device at a time ----
    const dk = L.K('dev:' + s.uid);
    const cur = await L.kv('GET', dk);
    if (b.beat) {
      if (!(await L.rateLimit('beat:' + s.uid, 30, 600))) return L.json(res, 429, { error: 'slow' });
      if (cur && cur !== device) return L.json(res, 409, { error: 'taken' });
      await L.kv('SET', dk, device, 'EX', DEVICE_TTL);
      if (/^S-[A-Z0-9]{8}$/.test(String(b.s || ''))) {
        const pb = L.K('pb:' + s.uid);
        await L.kv('SADD', pb, String(b.s).slice(2));
        await L.kv('EXPIRE', pb, 86400);
      }
      if (b.id && Array.isArray(b.w)) {
        const cw = await L.loadContent();
        await L.recordWatched(s.uid, cw.items.find(x => x.id === b.id && x.kind === 'lecture'), b.w);
      }
      try {
        const lv = JSON.parse(await L.kv('HGET', L.K('live'), s.uid) || 'null');
        if (lv) { lv.t = Date.now(); await L.kv('HSET', L.K('live'), s.uid, JSON.stringify(lv)); }
      } catch (e) { /* ignore */ }
      return L.json(res, 200, { ok: true });
    }
    if (!(await L.rateLimit('play:' + s.uid, 40, 600))) {
      await L.alert('rate-limit', s, 'too many plays', req);
      return L.json(res, 429, { error: 'slow' });
    }
    if (cur && cur !== device && !b.take) return L.json(res, 409, { error: 'other_device' });
    if (cur && cur !== device && b.take) await L.alert('device-takeover', s, 'switched device', req);

    const c = await L.loadContent();
    const it = c.items.find(x => x.id === b.id);
    if (!it || it.status !== 'ready' || !it.videoId) {
      await L.authFail(s, 'unknown lesson', req);
      return L.json(res, 404, { error: 'not_found' });
    }
    if (!L.hasTier(s, it.tier)) {
      await L.authFail(s, 'tier', req);
      await L.alert('tier-probe', s, 'tried to play a ' + it.tier + ' lesson', req);
      return L.json(res, 403, { error: 'tier', tier: it.tier });
    }
    if (it.kind === 'lecture' && !s.admin && !(await L.isUnlocked(s.uid)) &&
        (await L.lectureUnlocks(s.uid)).indexOf(it.id) < 0) {
      if (!(await L.payoutOpen(s.uid))) return L.json(res, 403, { error: 'payout_lock' });
      const done = (await L.kv('SMEMBERS', L.K('done:' + s.uid))) || [];
      if (!L.lectureOpen(c, it.id, done)) {
        await L.authFail(s, 'locked lecture', req);
        await L.alert('locked-probe', s, 'tried to play a locked lecture', req);
        return L.json(res, 403, { error: 'locked' });
      }
    }

    // Daily cap on different videos (DAILY_VIDEO_LIMIT, default 30, 0 = off):
    // plenty for real watching, stops bulk ripping of every breakdown.
    const dayCap = parseInt(L.env('DAILY_VIDEO_LIMIT', '30'), 10);
    if (dayCap > 0 && !s.admin) {
      const dkey = L.K('dv:' + s.uid + ':' + new Date().toISOString().slice(0, 10));
      const already = await L.kv('SISMEMBER', dkey, it.id);
      if (!already && Number(await L.kv('SCARD', dkey)) >= dayCap) {
        await L.alert('daily-limit', s, 'hit the limit of ' + dayCap + ' different videos today', req);
        return L.json(res, 429, { error: 'daily_limit', limit: dayCap });
      }
      await L.kv('SADD', dkey, it.id);
      await L.kv('EXPIRE', dkey, 2 * 86400);
    }

    // Authorised devices: each member may use DEVICE_LIMIT computers
    // (default 3) within 30 days. Browsers on the same computer (Chrome and
    // Brave, or the same browser after clearing its data) count once: same
    // operating system, screen, colour depth, time zone and graphics card,
    // or the same network when the graphics card can't be read.
    const lim = parseInt(L.env('DEVICE_LIMIT', '3'), 10);
    const dvs = L.K('devs:' + s.uid);
    const flat = (await L.kv('HGETALL', dvs)) || [];
    const known = {};
    for (let i = 0; i + 1 < flat.length; i += 2) {
      let r = null; try { r = JSON.parse(flat[i + 1]); } catch (e) { r = null; }
      if (r && Date.now() - r.last < 30 * 86400000) known[flat[i]] = r;
      else await L.kv('HDEL', dvs, flat[i]);
    }
    const hw = machine(b.hw, req);
    let group = known[device] ? (known[device].g || device) : '';
    if (!group && hw) {
      for (const id of Object.keys(known)) {
        const k = known[id];
        if (!k.hw || k.hw.base !== hw.base) continue;
        // both name a graphics card: it decides. One can't be read: same network.
        const same = hw.gpu && k.hw.gpu ? hw.gpu === k.hw.gpu : k.ip === L.ip(req);
        if (same) {
          group = k.g || id;
          if (!hw.gpu) hw.gpu = k.hw.gpu;          // it's that computer: same card
          break;
        }
      }
    }
    const groups = new Set(Object.keys(known).map(id => known[id].g || id));
    if (!group && lim > 0 && !s.admin && groups.size >= lim) {
      await L.alert('device-limit', s, 'new device refused (' + lim + ' already in use)', req);
      return L.json(res, 403, { error: 'device_limit', limit: lim });
    }
    await L.kv('HSET', dvs, device, JSON.stringify({
      first: known[device] ? known[device].first : Date.now(), last: Date.now(),
      g: group || device, hw: hw || (known[device] && known[device].hw) || null,
      ip: L.ip(req), ua: String(req.headers['user-agent'] || '').slice(0, 160) }));

    await L.kv('SET', dk, device, 'EX', DEVICE_TTL);

    // Per-play watermark, drawn by VdoCipher's player: the member's short
    // viewer code repeated at several sizes, their @handle in an accent
    // colour, and a playback session id + time. All move to random spots.
    const psid = L.rid(4).toUpperCase();
    const pick = (name, def) => '0x' + ((String(L.env(name, def)).replace(/^#|^0x/i, '')
      .match(/^[0-9a-f]{6}$/i) || [def])[0].toUpperCase());
    const grey = pick('WATERMARK_COLOR', '5A5A5A');   // main marks
    const blue = pick('WATERMARK_ACCENT', '3D6FB6');  // handle + one code
    const hex = grey.slice(2);
    const code = L.memberCode(s.uid);
    const handle = s.username || s.name;
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const mark = (text, color, size, alpha, interval) =>
      ({ type: 'rtext', text: text, color: color, size: String(size),
        alpha: String(alpha), interval: String(interval) });
    // Only play on our own domain(s) (VdoCipher whitelist; covers subdomains).
    const domains = L.env('PLAYBACK_DOMAINS') || (L.env('SITE_HOSTS') ?
      L.env('SITE_HOSTS').split(',')[0].trim().replace(/^www\./, '') :
      String(req.headers.host || '').split(':')[0]);
    // trusted-VPN members skip the IP lock: their VPN can make the address we
    // see differ from the one VdoCipher's license server sees
    const ipLock = L.env('LOCK_OTP_IP') === '1' && !(await L.vpnTrusted(s.uid));
    const otp = await L.vdo('POST', '/videos/' + encodeURIComponent(it.videoId) + '/otp', {
      ttl: 90,                      // key must be used within 90 seconds
      userId: s.uid,               // VdoCipher viewer analytics / sharing detection
      whitelisthref: domains,
      // LOCK_OTP_IP=1: the key only works from the member's own IPv4 address
      ...(ipLock && /^\d{1,3}(\.\d{1,3}){3}$/.test(L.ip(req)) ?
        { ipGeo: { allow: [L.ip(req)] } } : {}),
      annotate: JSON.stringify(L.env('WATERMARK_MODE') === 'bold' ? [
        mark(code, grey, 30, 0.55, 5000),
        mark(code, grey, 22, 0.40, 7000),
        mark(code, grey, 26, 0.32, 9000),
        mark(code, blue, 40, 0.60, 6000),
        mark(handle, blue, 26, 0.65, 8000),
        mark('S-' + psid + ' \u00b7 ' + stamp + ' \u00b7 ' + s.uid, grey, 16, 0.45, 10000),
        mark(code + ' ' + s.uid + ' S-' + psid + ' ' + stamp, grey, 15, 0.035, 45000)
      ] : subtle(code, handle, s.uid, psid, stamp, L.env('WATERMARK_COLOR') ? grey : '0x8A8A8A'))
    });
    await L.kv('SADD', L.K('seen:' + s.uid), it.id);
    // first time this lecture was opened: the completion clock starts here
    await L.kv('SET', L.K('start:' + s.uid + ':' + it.id), String(Date.now()),
      'NX', 'EX', 90 * 86400);

    // Leak tracing: who played what, when, from where.
    const ip = L.ip(req);
    await L.kv('LPUSH', L.K('plays'), JSON.stringify({
      t: Date.now(), sid: 'S-' + psid, code: code, uid: s.uid, name: s.name, item: it.id, title: it.title,
      ip: ip, ua: String(req.headers['user-agent'] || '').slice(0, 160),
      country: String(req.headers['x-vercel-ip-country'] || '').slice(0, 4),
      city: decodeURIComponent(String(req.headers['x-vercel-ip-city'] || '')).slice(0, 40)
    }));
    await L.kv('LTRIM', L.K('plays'), 0, 19999);
    await L.noteNet(s, req, 'watching ' + it.title);
    await L.kv('HSET', L.K('live'), s.uid, JSON.stringify({ t: Date.now(), t0: Date.now(),
      name: s.name, code: code, item: it.id, title: it.title, device: device, ip: ip,
      sid: 'S-' + psid, country: String(req.headers['x-vercel-ip-country'] || '').slice(0, 4) }));
    await L.hist(s.uid, { type: 'play', t: Date.now(), sid: 'S-' + psid, item: it.id, title: it.title,
      ip: ip, device: device, country: String(req.headers['x-vercel-ip-country'] || '').slice(0, 4),
      city: decodeURIComponent(String(req.headers['x-vercel-ip-city'] || '')).slice(0, 40),
      ua: String(req.headers['user-agent'] || '').slice(0, 160) });
    // same browser used by two different accounts = account sharing
    const dvk = L.K('dvu:' + device);
    await L.kv('SADD', dvk, s.uid);
    await L.kv('EXPIRE', dvk, 90 * 86400);
    const dOthers = ((await L.kv('SMEMBERS', dvk)) || []).filter(x => x !== s.uid);
    if (dOthers.length && !s.admin) {
      await L.alert('shared-device', s, 'same browser as ' + dOthers.slice(0, 5).join(', '), req);
    }
    // Sharing check: one account playing from 3+ networks in a day.
    const day = new Date().toISOString().slice(0, 10);
    const ik = L.K('ips:' + s.uid + ':' + day);
    if ((await L.kv('SADD', ik, ip)) === 1) {
      await L.kv('EXPIRE', ik, 172800);
      const n = await L.kv('SCARD', ik);
      if (n >= 3 && !(await L.vpnTrusted(s.uid))) {
        await L.alert('ip-anomaly', s, n + ' different networks today', req);
      }
    }
    // Country hopping (VPN switching / shared account): 2+ countries in a day.
    const country = String(req.headers['x-vercel-ip-country'] || '').slice(0, 4);
    if (country && !(await L.vpnTrusted(s.uid))) {
      const ck = L.K('cc:' + s.uid + ':' + day);
      if ((await L.kv('SADD', ck, country)) === 1) {
        await L.kv('EXPIRE', ck, 172800);
        const nc = await L.kv('SCARD', ck);
        if (nc >= 2) {
          const all = ((await L.kv('SMEMBERS', ck)) || []).join(', ');
          await L.alert('geo-anomaly', s, 'played from ' + nc + ' countries today: ' + all, req);
        }
      }
    }
    // Binge pattern typical of ripping: 8+ different videos started in 20 min.
    const bk = L.K('binge:' + s.uid);
    if ((await L.kv('SADD', bk, it.id)) === 1) {
      const nb = await L.kv('SCARD', bk);
      if (nb === 1) await L.kv('EXPIRE', bk, 1200);
      if (nb === 8) await L.alert('binge', s, '8 different videos started within 20 minutes', req);
    }
    // Keys without watching: download tools take the key and never play.
    // The page reports each session within ~15 s of playing (heartbeat).
    // 5 of the last 10 sessions (older than 2 min) never reported = alert.
    if (!s.admin) {
      const pk = L.K('ps:' + s.uid);
      const recent = (await L.kv('LRANGE', pk, 0, 9)) || [];
      const watched = (await L.kv('SMEMBERS', L.K('pb:' + s.uid))) || [];
      const old = recent.map(x => x.split('|')).filter(x => Date.now() - Number(x[1]) > 120000);
      const silent = old.filter(x => watched.indexOf(x[0]) < 0).length;
      if (old.length >= 5 && silent >= 5) {
        const first = await L.kv('SET', L.K('nowatch:' + s.uid), '1', 'NX', 'EX', 86400);
        if (first === 'OK') {
          await L.alert('keys-no-watch', s, silent + ' of the last ' + old.length +
            ' video keys were never played', req);
        }
      }
      await L.kv('LPUSH', pk, psid + '|' + Date.now());
      await L.kv('LTRIM', pk, 0, 19);
      await L.kv('EXPIRE', pk, 86400);
    }
    // lectures not yet completed: how far the member may seek (watched so far)
    let reach = null;
    if (it.kind === 'lecture' && !s.admin && !(await L.isUnlocked(s.uid)) &&
        !(((await L.kv('SMEMBERS', L.K('done:' + s.uid))) || []).indexOf(it.id) >= 0)) {
      reach = await L.watchedReach(s.uid, it);
    }
    L.json(res, 200, { otp: otp.otp, playbackInfo: otp.playbackInfo, session: 'S-' + psid,
      wm: '#' + hex, code: code, reach: reach });
  } catch (e) {
    console.error('play', e);
    L.json(res, 502, { error: 'player' });
  }
};
