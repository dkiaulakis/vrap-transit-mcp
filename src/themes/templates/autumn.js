/**
 * Autumn seasonal theme template.
 */
export const autumnTheme = Object.freeze({
  id: 'autumn',
  bodyClass: 'theme-autumn',
  badgeKey: 'planner.seasonBadgeAutumn',
  effects: Object.freeze({
    snow: false,
    festiveLights: false,
  }),
  cssVars: Object.freeze({
    '--theme-brand-primary': '#7C2D12',
    '--theme-brand-hover': '#581D0A',
    '--theme-accent': '#B45309',
    '--theme-hero-bg': 'linear-gradient(180deg, #FFF7ED 0%, #FFFBEB 100%)',
    '--theme-hero-art-bg': '#FFEDD5',
    '--theme-badge-bg': '#FFFFFF',
    '--theme-badge-border': '#FDBA74',
    '--theme-promo-bg': '#FFF7ED',
    '--theme-strip-bg': 'linear-gradient(180deg, #FFF3E0 0%, #FFFFFF 100%)',
  }),
  assets: Object.freeze({
    busHero: '/assets/themes/christmas/bus-hero.webp',
    aiAssistant: '/assets/themes/christmas/ai-assistant.webp',
    lostFound: '/assets/themes/christmas/lost-found.webp',
    ogShare: '/assets/themes/christmas/og-share.webp',
    ogSharePng: '/assets/themes/christmas/og-share.png',
  }),
});
