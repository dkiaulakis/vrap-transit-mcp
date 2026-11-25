#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  let baseUrl = process.env.VRAP_AUDIT_URL || 'http://127.0.0.1:8792';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--url' && argv[i + 1]) {
      baseUrl = argv[i + 1];
      i += 1;
    }
  }
  return { baseUrl: baseUrl.replace(/\/+$/, '') };
}

async function runCheck(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    return { name, pass: true, durationMs: Date.now() - started, detail };
  } catch (err) {
    return { name, pass: false, durationMs: Date.now() - started, error: err?.message || String(err) };
  }
}

export async function runSecurityAudit(baseUrl, opts = {}) {
  const checks = [];
  const writeToken = opts.writeToken || process.env.VRAP_MCP_WRITE_TOKEN || '';

  checks.push(
    await runCheck('security_headers_and_csp', async () => {
      const res = await fetch(`${baseUrl}/`);
      const xPoweredBy = res.headers.get('x-powered-by');
      if (xPoweredBy) throw new Error(`x-powered-by header exposed: ${xPoweredBy}`);
      const xcto = res.headers.get('x-content-type-options');
      if (xcto !== 'nosniff') throw new Error(`missing x-content-type-options: ${xcto}`);
      const csp = res.headers.get('content-security-policy') || '';
      if (!csp.includes("default-src 'self'") || !csp.includes("frame-ancestors 'none'")) {
        throw new Error(`CSP missing strict directives: ${csp}`);
      }
      return { status: res.status, hasCsp: true, xcto };
    })
  );

  checks.push(
    await runCheck('sqli_payloads_rejected_or_safe', async () => {
      const payloads = ["' OR 1=1--", '"; DROP TABLE stops;--', '1 UNION SELECT * FROM sqlite_master'];
      for (const payload of payloads) {
        const res = await fetch(`${baseUrl}/api/places/search?q=${encodeURIComponent(payload)}`);
        if (res.status >= 500) {
          throw new Error(`SQLi payload caused HTTP ${res.status} on /api/places/search`);
        }
        const planRes = await fetch(
          `${baseUrl}/api/plan?from=${encodeURIComponent(payload)}&to=${encodeURIComponent('Stotis')}`
        );
        if (planRes.status >= 500) {
          throw new Error(`SQLi payload caused HTTP ${planRes.status} on /api/plan`);
        }
      }
      return { testedPayloads: payloads.length };
    })
  );

  checks.push(
    await runCheck('xss_not_reflected_unescaped', async () => {
      const xss = '<script>alert(1)</script><img src=x onerror=alert(1)>';
      const res = await fetch(`${baseUrl}/api/places/search?q=${encodeURIComponent(xss)}`);
      const ctype = res.headers.get('content-type') || '';
      const xcto = res.headers.get('x-content-type-options');
      if (!ctype.includes('application/json') || xcto !== 'nosniff') {
        throw new Error(`JSON endpoint missing safe content-type/nosniff: ${ctype} / ${xcto}`);
      }
      for (const htmlPath of ['/', '/routes', '/announcements']) {
        const pageRes = await fetch(`${baseUrl}${htmlPath}?q=${encodeURIComponent(xss)}`);
        const pageBody = await pageRes.text();
        if (pageBody.includes('<script>alert(1)</script>') || pageBody.includes('onerror=alert(1)')) {
          throw new Error(`Unescaped XSS payload reflected in HTML page ${htmlPath}`);
        }
      }
      return { apiStatus: res.status, apiContentType: ctype };
    })
  );

  checks.push(
    await runCheck('path_traversal_blocked', async () => {
      const paths = ['/../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/assets/../../package.json'];
      for (const p of paths) {
        const res = await fetch(`${baseUrl}${p}`);
        const text = await res.text();
        if (res.status === 200 && (text.includes('root:x:') || text.includes('"better-sqlite3"'))) {
          throw new Error(`Path traversal leaked sensitive content on ${p}`);
        }
      }
      return { testedPaths: paths.length };
    })
  );

  checks.push(
    await runCheck('oversized_json_body_rejected', async () => {
      const bigBody = JSON.stringify({ pad: 'A'.repeat(600 * 1024) });
      const res = await fetch(`${baseUrl}/api/lost-found`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bigBody
      });
      if (res.status !== 413 && res.status !== 400 && res.status !== 503) {
        throw new Error(`Expected 413/400/503 for 600KB JSON body, got ${res.status}`);
      }
      return { status: res.status };
    })
  );

  checks.push(
    await runCheck('mcp_unauthorized_write_blocked', async () => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: {
            name: 'publish_announcement',
            arguments: {
              titleLt: 'Unauthorized test',
              summaryLt: 'Should fail',
              bodyHtmlLt: '<p>blocked</p>',
              severity: 'info'
            }
          }
        })
      });
      const text = await res.text();
      if (res.status !== 401 && !text.includes('unauthorized') && !text.includes('Unauthorized')) {
        throw new Error(`Expected 401/unauthorized for MCP write without Bearer token, got ${res.status}: ${text}`);
      }
      return { status: res.status };
    })
  );

  checks.push(
    await runCheck('mcp_dns_rebinding_blocked', async () => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'tools/list' })
      });
      if (res.status !== 403) {
        throw new Error(`Expected 403 for foreign Origin on /mcp, got ${res.status}`);
      }
      return { status: res.status };
    })
  );

  checks.push(
    await runCheck('invalid_emergency_mode_rejected', async () => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(writeToken ? { Authorization: `Bearer ${writeToken}` } : {})
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 101,
          method: 'tools/call',
          params: {
            name: 'set_emergency_mode',
            arguments: { mode: 'invalid_mode_exploit' }
          }
        })
      });
      const text = await res.text();
      if (res.status === 200 && !text.includes('error') && !text.includes('isError')) {
        throw new Error(`Expected error for invalid emergency mode, got: ${text}`);
      }
      return { status: res.status };
    })
  );

  checks.push(
    await runCheck('rate_limit_or_burst_resilience', async () => {
      const statuses = [];
      for (let i = 0; i < 25; i += 1) {
        const res = await fetch(`${baseUrl}/api/lost-found`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invalid: true })
        });
        statuses.push(res.status);
      }
      if (statuses.some((s) => s >= 500 && s !== 503)) {
        throw new Error(`Burst triggered unexpected 5xx: ${statuses.join(',')}`);
      }
      const rateLimited429Count = statuses.filter((s) => s === 429).length;
      if (rateLimited429Count === 0) {
        throw new Error(`Expected rate limiting (429) on /api/lost-found burst, got: ${statuses.join(',')}`);
      }
      return {
        requests: statuses.length,
        rateLimited429Count,
        clientRejectedCount: statuses.filter((s) => s === 400 || s === 422 || s === 429).length
      };
    })
  );

  const passed = checks.filter((c) => c.pass).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0,
    baseUrl,
    total: checks.length,
    passed,
    failed,
    checks
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { baseUrl } = parseArgs(process.argv.slice(2));
  const summary = await runSecurityAudit(baseUrl);
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.ok ? 0 : 1);
}
