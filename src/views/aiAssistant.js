import { t } from '../i18n/index.js';
import { resolveTheme } from '../themes/registry.js';
import { escapeHtml } from './helpers.js';
import { renderAssistantIconSvg, renderCopySvg, renderExternalArrowSvg } from './illustrations.js';

/**
 * Render the passenger-friendly AI / DI Assistant guide page with copyable SKILL.md,
 * one-tap sample prompts, copyable MCP endpoint & config, and new-window technical links.
 */
export function renderAiAssistantPage({ lang, baseUrl = 'https://vrap.mpro.site', skillMarkdown = '', theme = null }) {
  const activeTheme = theme || resolveTheme();
  const origin = String(baseUrl || 'https://vrap.mpro.site').replace(/\/+$/, '');
  const mcpUrl = `${origin}/mcp`;
  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'vrap-vilnius-transit': {
          type: 'http',
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );
  const newTabHint = t(lang, 'ai.opensNewTab');
  const copiedLabel = t(lang, 'ai.copiedBtn');

  const samplePrompts = [
    t(lang, 'ai.example1'),
    t(lang, 'ai.example2'),
    t(lang, 'ai.example3'),
  ];

  const techLinks = [
    { href: '/skill.md', label: t(lang, 'ai.openSkillMd') },
    { href: '/.well-known/mcp.json', label: t(lang, 'ai.openMcpDescriptor') },
    { href: '/llms.txt', label: t(lang, 'ai.openLlmsTxt') },
    { href: '/llms-full.txt', label: t(lang, 'ai.openLlmsFull') },
  ];

  return `<div class="container">
    <nav class="breadcrumb" aria-label="${escapeHtml(t(lang, 'nav.breadcrumbAria'))}">
      <a href="/${escapeHtml(lang)}/">${escapeHtml(t(lang, 'nav.plan'))}</a> /
      <span aria-current="page">${escapeHtml(t(lang, 'ai.title'))}</span>
    </nav>

    <section class="card ai-hero">
      <div class="ai-hero__copy">
        <span class="winter-badge">${renderAssistantIconSvg()}<span>${escapeHtml(t(lang, 'ai.badge'))}</span></span>
        <h1>${escapeHtml(t(lang, 'ai.title'))}</h1>
        <p class="page-head__sub">${escapeHtml(t(lang, 'ai.subtitle'))}</p>
        <div class="ai-hero__actions">
          <button type="button" class="btn btn--primary btn--lg js-copy-target" data-copy-target="ai-skill-code" data-copied-label="${escapeHtml(copiedLabel)}">
            ${renderCopySvg()}<span>${escapeHtml(t(lang, 'ai.copySkillBtn'))}</span>
          </button>
          <a class="btn btn--secondary btn--lg" href="/skill.md" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(t(lang, 'ai.openRawSkillBtn'))} (${escapeHtml(newTabHint)})">
            <span>${escapeHtml(t(lang, 'ai.openRawSkillBtn'))}</span>${renderExternalArrowSvg()}
          </a>
        </div>
      </div>
      <div class="ai-hero__art">
        <img src="${escapeHtml(activeTheme.assets.aiAssistant)}" alt="${escapeHtml(t(lang, 'ai.artAlt'))}" width="720" height="538" loading="eager">
      </div>
    </section>

    <section class="section card">
      <div class="section-head">
        <h2>${escapeHtml(t(lang, 'ai.step1Title'))}</h2>
        <button type="button" class="btn btn--secondary btn--sm js-copy-target" data-copy-target="ai-skill-code" data-copied-label="${escapeHtml(copiedLabel)}">
          ${renderCopySvg()}<span>${escapeHtml(t(lang, 'ai.copySkillBtn'))}</span>
        </button>
      </div>
      <p class="muted-note">${escapeHtml(t(lang, 'ai.step1Desc'))}</p>
      <pre id="ai-skill-code" class="ai-code-box" tabindex="0"><code>${escapeHtml(skillMarkdown)}</code></pre>
    </section>

    <section class="section card">
      <h2>${escapeHtml(t(lang, 'ai.step2Title'))}</h2>
      <p class="muted-note">${escapeHtml(t(lang, 'ai.step2Desc'))}</p>
      <div class="ai-prompt-grid">
        ${samplePrompts
          .map(
            (prompt) => `<article class="ai-prompt-card">
              <p class="ai-prompt-card__text">“${escapeHtml(prompt)}”</p>
              <button type="button" class="btn btn--secondary btn--sm js-copy-text" data-copy-text="${escapeHtml(prompt)}" data-copied-label="${escapeHtml(copiedLabel)}">
                ${renderCopySvg()}<span>${escapeHtml(t(lang, 'ai.copyPromptBtn'))}</span>
              </button>
            </article>`,
          )
          .join('')}
      </div>
    </section>

    <section class="section card">
      <h2>${escapeHtml(t(lang, 'ai.step3Title'))}</h2>
      <p class="muted-note">${escapeHtml(t(lang, 'ai.step3Desc'))}</p>

      <div class="ai-endpoint-group">
        <span class="field-label">${escapeHtml(t(lang, 'ai.mcpEndpointLabel'))}</span>
        <div class="ai-endpoint-bar">
          <code id="ai-mcp-url" class="ai-endpoint-code">${escapeHtml(mcpUrl)}</code>
          <button type="button" class="btn btn--primary btn--sm js-copy-target" data-copy-target="ai-mcp-url" data-copied-label="${escapeHtml(copiedLabel)}">
            ${renderCopySvg()}<span>${escapeHtml(t(lang, 'ai.copyMcpUrlBtn'))}</span>
          </button>
        </div>
      </div>

      <details class="card qr-poster-collapse ai-config-collapse">
        <summary class="qr-poster-collapse__summary">${escapeHtml(t(lang, 'ai.mcpConfigToggle'))}</summary>
        <div class="ai-config-body">
          <pre id="ai-mcp-config" class="ai-code-box ai-code-box--compact" tabindex="0"><code>${escapeHtml(mcpConfigJson)}</code></pre>
          <button type="button" class="btn btn--secondary btn--sm js-copy-target" data-copy-target="ai-mcp-config" data-copied-label="${escapeHtml(copiedLabel)}">
            ${renderCopySvg()}<span>${escapeHtml(t(lang, 'ai.copyMcpConfigBtn'))}</span>
          </button>
        </div>
      </details>
    </section>

    <section class="section card">
      <h2>${escapeHtml(t(lang, 'ai.techLinksTitle'))}</h2>
      <p class="muted-note">${escapeHtml(t(lang, 'ai.techLinksNote'))}</p>
      <div class="ai-tech-links">
        ${techLinks
          .map(
            (item) => `<a class="btn btn--secondary" href="${escapeHtml(item.href)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(item.label)} (${escapeHtml(newTabHint)})">
              <span>${escapeHtml(item.label)}</span>${renderExternalArrowSvg()}
            </a>`,
          )
          .join('')}
      </div>
      <p class="ai-back-row">
        <a class="btn btn--primary" href="/${escapeHtml(lang)}/">${escapeHtml(t(lang, 'ai.backToPlanner'))}</a>
      </p>
    </section>
  </div>`;
}
