import { christmasTheme } from './templates/christmas.js';
import { winterTheme } from './templates/winter.js';
import { springTheme } from './templates/spring.js';
import { summerTheme } from './templates/summer.js';
import { autumnTheme } from './templates/autumn.js';

export const DEFAULT_THEME_ID = 'christmas';

export const THEME_TEMPLATES = Object.freeze({
  christmas: christmasTheme,
  winter: winterTheme,
  spring: springTheme,
  summer: summerTheme,
  autumn: autumnTheme,
});

export function normalizeThemeId(raw) {
  if (Array.isArray(raw)) raw = raw[0];
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidThemeId(raw) {
  const id = normalizeThemeId(raw);
  return Object.hasOwn(THEME_TEMPLATES, id);
}

/**
 * Resolve active seasonal/holiday theme.
 * Priority: valid `?theme=` query parameter > valid `VRAP_THEME` env > default `'christmas'`.
 */
export function resolveTheme({ queryTheme, envTheme, env } = {}) {
  const queryId = normalizeThemeId(queryTheme);
  if (queryId && Object.hasOwn(THEME_TEMPLATES, queryId)) {
    return THEME_TEMPLATES[queryId];
  }
  const configuredId = normalizeThemeId(envTheme ?? env?.VRAP_THEME);
  if (configuredId && Object.hasOwn(THEME_TEMPLATES, configuredId)) {
    return THEME_TEMPLATES[configuredId];
  }
  return THEME_TEMPLATES[DEFAULT_THEME_ID];
}

export function serializeThemeStyle(theme) {
  const vars = theme?.cssVars || THEME_TEMPLATES[DEFAULT_THEME_ID].cssVars;
  return Object.entries(vars)
    .map(([key, value]) => `${key}:${value}`)
    .join(';');
}
