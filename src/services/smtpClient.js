import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

function stripCrlf(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeEmailAddress(addr) {
  const clean = stripCrlf(addr);
  const angleMatch = clean.match(/<([^<>\s]+@[^<>\s]+)>/);
  const raw = angleMatch ? angleMatch[1] : clean;
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(raw)) {
    throw new Error(`Invalid email address: ${raw || '(empty)'}`);
  }
  return raw;
}

function encodeRfc2047Utf8(text) {
  const clean = stripCrlf(text);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64(text) {
  const b64 = Buffer.from(String(text || ''), 'utf8').toString('base64');
  return b64.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

function dotStuff(mimeMessage) {
  return String(mimeMessage || '')
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..');
}

function buildMimeMessage({
  from,
  to,
  replyTo,
  subject,
  text,
  html,
  headers = {},
  messageId,
}) {
  const fromAddr = sanitizeEmailAddress(from);
  const toList = (Array.isArray(to) ? to : [to]).map(sanitizeEmailAddress);
  const boundary = `vrap-alt-${crypto.randomBytes(12).toString('hex')}`;
  const nowDate = new Date().toUTCString();

  const headerLines = [
    `Date: ${nowDate}`,
    `From: ${stripCrlf(from)}`,
    `To: ${toList.join(', ')}`,
    ...(replyTo ? [`Reply-To: ${sanitizeEmailAddress(replyTo)}`] : []),
    `Subject: ${encodeRfc2047Utf8(subject)}`,
    `Message-ID: ${stripCrlf(messageId)}`,
    'MIME-Version: 1.0',
  ];

  for (const [k, v] of Object.entries(headers || {})) {
    const cleanKey = stripCrlf(k).replace(/[^A-Za-z0-9-]/g, '');
    if (!cleanKey || /^(from|to|cc|bcc|subject|reply-to|message-id|mime-version|content-type|date)$/i.test(cleanKey)) {
      continue;
    }
    headerLines.push(`${cleanKey}: ${stripCrlf(v)}`);
  }

  headerLines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(text || ''),
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(html || `<pre>${String(text || '')}</pre>`),
    `--${boundary}--`,
  ];

  return {
    envelopeFrom: fromAddr,
    envelopeTo: toList,
    raw: `${headerLines.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n`,
  };
}

function createLineReader(socket, timeoutMs) {
  let activeSocket = socket;
  let buf = '';
  const queuedLines = [];
  let waiter = null;
  let closedErr = null;

  function onData(chunk) {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (waiter) {
        const { resolve } = waiter;
        waiter = null;
        resolve(line);
      } else {
        queuedLines.push(line);
      }
    }
  }

  function onErr(err) {
    closedErr = err || new Error('SMTP connection closed');
    if (waiter) {
      const { reject } = waiter;
      waiter = null;
      reject(closedErr);
    }
  }

  function attach(sock) {
    activeSocket = sock;
    sock.setTimeout(timeoutMs, () => onErr(new Error(`SMTP socket timeout after ${timeoutMs}ms`)));
    sock.on('data', onData);
    sock.on('error', onErr);
    sock.on('close', () => {
      if (!closedErr) onErr(new Error('SMTP socket closed'));
    });
  }

  function detach(sock) {
    sock.removeListener('data', onData);
    sock.removeListener('error', onErr);
  }

  attach(socket);

  async function nextLine() {
    if (queuedLines.length > 0) return queuedLines.shift();
    if (closedErr) throw closedErr;
    return new Promise((resolve, reject) => {
      waiter = { resolve, reject };
    });
  }

  async function readResponse() {
    const lines = [];
    while (true) {
      const line = await nextLine();
      lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        const code = Number.parseInt(line.slice(0, 3), 10);
        return { code, lines, text: lines.join('\n') };
      }
    }
  }

  async function command(cmd, expectedCodes) {
    activeSocket.write(`${cmd}\r\n`);
    const res = await readResponse();
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP command failed (${res.code}): ${res.text}`);
    }
    return res;
  }

  return {
    getSocket: () => activeSocket,
    switchSocket(newSock) {
      detach(activeSocket);
      buf = '';
      queuedLines.length = 0;
      attach(newSock);
    },
    readResponse,
    command,
  };
}

/**
 * Send one email directly over TCP/TLS using RFC 5321 SMTP without third-party dependencies.
 * Supports internal relay port 25 (no AUTH/no TLS), STARTTLS (port 587), and SMTPS (port 465).
 */
export async function sendSmtpMail({
  host,
  port = 25,
  secure = false,
  starttls = false,
  user = '',
  pass = '',
  heloName = 'vrap.mpro.site',
  from,
  to,
  replyTo = '',
  subject,
  text,
  html,
  headers = {},
  timeoutMs = 10_000,
}) {
  if (!host) throw new Error('SMTP host is required');
  const numericPort = Number(port) || 25;
  const domainPart = sanitizeEmailAddress(from).split('@')[1] || 'vrap.mpro.site';
  const messageId = `<lf-${Date.now()}-${crypto.randomBytes(6).toString('hex')}@${domainPart}>`;

  const mime = buildMimeMessage({ from, to, replyTo, subject, text, html, headers, messageId });

  const initialSocket = await new Promise((resolve, reject) => {
    const onConnect = () => {
      sock.removeListener('error', onPreErr);
      resolve(sock);
    };
    const onPreErr = (err) => reject(err);
    const sock = secure
      ? tls.connect({ host, port: numericPort, servername: host }, onConnect)
      : net.createConnection({ host, port: numericPort }, onConnect);
    sock.setTimeout(timeoutMs, () => {
      sock.destroy(new Error(`SMTP connect timeout after ${timeoutMs}ms`));
    });
    sock.once('error', onPreErr);
  });

  const reader = createLineReader(initialSocket, timeoutMs);
  try {
    const banner = await reader.readResponse();
    if (banner.code !== 220) {
      throw new Error(`SMTP unexpected greeting (${banner.code}): ${banner.text}`);
    }

    const safeHelo = stripCrlf(heloName).replace(/[^A-Za-z0-9.-]/g, '') || 'vrap.mpro.site';
    let ehlo = await reader.command(`EHLO ${safeHelo}`, [250]);

    if (!secure && starttls && ehlo.text.toUpperCase().includes('STARTTLS')) {
      await reader.command('STARTTLS', [220]);
      const upgraded = await new Promise((resolve, reject) => {
        const tlsSock = tls.connect(
          { socket: reader.getSocket(), servername: host },
          () => resolve(tlsSock)
        );
        tlsSock.once('error', reject);
      });
      reader.switchSocket(upgraded);
      ehlo = await reader.command(`EHLO ${safeHelo}`, [250]);
    }

    if (user && pass) {
      const caps = ehlo.text.toUpperCase();
      if (caps.includes('AUTH') && caps.includes('PLAIN')) {
        const authBlob = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
        await reader.command(`AUTH PLAIN ${authBlob}`, [235]);
      } else if (caps.includes('AUTH') && caps.includes('LOGIN')) {
        await reader.command('AUTH LOGIN', [334]);
        await reader.command(Buffer.from(user, 'utf8').toString('base64'), [334]);
        await reader.command(Buffer.from(pass, 'utf8').toString('base64'), [235]);
      }
    }

    await reader.command(`MAIL FROM:<${mime.envelopeFrom}>`, [250]);
    for (const rcpt of mime.envelopeTo) {
      await reader.command(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await reader.command('DATA', [354]);

    const bodyWithTerminator = `${dotStuff(mime.raw)}\r\n.\r\n`;
    reader.getSocket().write(bodyWithTerminator);
    const dataAck = await reader.readResponse();
    if (dataAck.code !== 250) {
      throw new Error(`SMTP DATA rejected (${dataAck.code}): ${dataAck.text}`);
    }

    try {
      await reader.command('QUIT', [221]);
    } catch {
      // Server may close immediately after QUIT
    }

    return {
      ok: true,
      messageId,
      smtpResponse: dataAck.text,
    };
  } finally {
    try {
      reader.getSocket().destroy();
    } catch {
      // Ignore close errors
    }
  }
}
