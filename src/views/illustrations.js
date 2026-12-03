import { escapeHtml } from './helpers.js';

export function renderSnowflakeSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="2" x2="12" y2="22"/><path d="M17 5l-5 5-5-5"/><path d="M17 19l-5-5-5 5"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M5 7l5 5-5 5"/><path d="M19 7l-5 5 5 5"/></svg>`;
}

export function renderSparkleSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>`;
}

export function renderCopySvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

export function renderExternalArrowSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
}

export function renderSwapArrowsSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 16V4m0 0L3 8m4-4l4 4"/><path d="M17 8v12m0 0l4-4m-4 4l-4-4"/></svg>`;
}

export function renderArrowRightSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`;
}

export function renderChevronSvg(dir = 'down', className = 'ui-icon') {
  const paths = {
    left: '15 18 9 12 15 6',
    right: '9 18 15 12 9 6',
    up: '18 15 12 9 6 15',
    down: '6 9 12 15 18 9',
  };
  return `<svg class="${escapeHtml(className)}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="${paths[dir] || paths.down}"/></svg>`;
}

export function renderCloseSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
}

export function renderMapPinSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`;
}

export function renderWalkSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="4.5" r="1.8"/><path d="M9 11.5l3-2 2.5 2 2.5-.5"/><path d="M12 9.5v5l-2.5 6"/><path d="M12 14.5l3 2.5 1 3.5"/></svg>`;
}

export function renderExpandSvg(className = 'ui-icon') {
  return `<svg class="${escapeHtml(className)}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
}

/**
 * Playful animated miniature winter VRAP bus road strip with interactive greeting toast.
 */
export function renderWinterBusTrack({ greeting, buttonAria }) {
  return `<section class="winter-bus-strip card" aria-label="${escapeHtml(buttonAria)}">
    <div class="winter-bus-scene">
      <svg class="winter-pines" viewBox="0 0 640 54" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 54 L0 44 Q160 39 320 44 T640 44 L640 54 Z" fill="#E3EFF2"/>
        <polygon points="32,44 44,18 56,44" fill="#0E4D44" opacity="0.22"/>
        <polygon points="48,44 58,24 68,44" fill="#0E4D44" opacity="0.32"/>
        <polygon points="210,45 220,23 230,45" fill="#0E4D44" opacity="0.2"/>
        <polygon points="420,44 432,19 444,44" fill="#0E4D44" opacity="0.24"/>
        <polygon points="565,44 576,20 587,44" fill="#0E4D44" opacity="0.28"/>
        <rect x="115" y="18" width="4" height="27" rx="2" fill="#475569" opacity="0.55"/>
        <circle cx="117" cy="18" r="7" fill="#B41F24" opacity="0.75"/>
        <circle cx="117" cy="18" r="3" fill="#FFFFFF"/>
        <circle cx="88" cy="12" r="2" fill="#FFFFFF" opacity="0.8"/>
        <circle cx="312" cy="14" r="2.2" fill="#FFFFFF" opacity="0.85"/>
        <circle cx="510" cy="11" r="2" fill="#FFFFFF" opacity="0.8"/>
      </svg>

      <div class="winter-bus-lane">
        <button type="button" class="winter-bus-btn" data-greeting="${escapeHtml(greeting)}" aria-label="${escapeHtml(buttonAria)}">
          <svg class="winter-bus-svg" width="84" height="36" viewBox="0 0 84 36" aria-hidden="true">
            <rect x="4" y="5" width="68" height="23" rx="6" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.4"/>
            <path d="M5 7 Q5 5 8 5 H68 Q72 5 72 8 V19 H4 V8 Z" fill="#0F172A"/>
            <rect x="22" y="2" width="28" height="4" rx="2" fill="#E2E8F0" stroke="#94A3B8" stroke-width="0.6"/>
            <rect x="4" y="24" width="68" height="2.2" rx="1" fill="#0E4D44"/>
            <rect x="9" y="8" width="12" height="9" rx="1.8" fill="#1E293B"/>
            <rect x="24" y="8" width="12" height="9" rx="1.8" fill="#1E293B"/>
            <rect x="39" y="8" width="12" height="9" rx="1.8" fill="#1E293B"/>
            <path d="M54 8 H68 L70 18 H54 Z" fill="#334155"/>
            <rect x="70" y="19" width="2.5" height="6" rx="1" fill="#F59E0B"/>
            <polygon class="winter-bus-beam" points="73,18 84,14 84,26 73,24" fill="#FDE68A" opacity="0.5"/>
            <circle cx="20" cy="29" r="5" fill="#111827"/>
            <circle cx="20" cy="29" r="2.2" fill="#E2E8F0"/>
            <circle cx="57" cy="29" r="5" fill="#111827"/>
            <circle cx="57" cy="29" r="2.2" fill="#E2E8F0"/>
          </svg>
        </button>
      </div>
    </div>
    <p id="winter-bus-toast" class="winter-bus-toast" role="status" aria-live="polite" hidden></p>
  </section>`;
}

/** Crisp geometric AI/terminal icon replacing decorative SaaS sparkles. */
export function renderAssistantIconSvg(className = 'ui-icon') {
  return `<svg class="${className}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><polyline points="8 9 11 12 8 15"/><line x1="13" y1="15" x2="16" y2="15"/></svg>`;
}

/** Render seasonal/holiday badge icon matched to active theme template. */
export function renderSeasonIconSvg(theme, className = 'ui-icon') {
  const id = theme?.id || 'christmas';
  if (id === 'christmas') {
    return `<svg class="${className}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 6 10 9 10 4 17 11 17 11 22 13 22 13 17 20 17 15 10 18 10 12 2"/></svg>`;
  }
  if (id === 'spring' || id === 'summer') {
    return `<svg class="${className}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12"/></svg>`;
  }
  if (id === 'autumn') {
    return `<svg class="${className}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>`;
  }
  return renderSnowflakeSvg(className);
}
