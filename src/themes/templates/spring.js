/**
 * Spring seasonal theme template.
 */
export const springTheme = Object.freeze({
  id: 'spring',
  bodyClass: 'theme-spring',
  badgeKey: 'planner.seasonBadgeSpring',
  effects: Object.freeze({
    snow: false,
    festiveLights: false,
  }),
  cssVars: Object.freeze({
    '--theme-brand-primary': '#14532D',
    '--theme-brand-hover': '#0D3B1F',
    '--theme-accent': '#047857',
    '--theme-hero-bg': 'linear-gradient(180deg, #ECFDF5 0%, #F7FEF9 100%)',
    '--theme-hero-art-bg': '#D1FAE5',
    '--theme-badge-bg': '#FFFFFF',
    '--theme-badge-border': '#6EE7B7',
    '--theme-promo-bg': '#ECFDF5',
    '--theme-strip-bg': 'linear-gradient(180deg, #E6F9EE 0%, #FFFFFF 100%)',
  }),
  assets: Object.freeze({
    busHero: '/assets/themes/christmas/bus-hero.webp',
    aiAssistant: '/assets/themes/christmas/ai-assistant.webp',
    lostFound: '/assets/themes/christmas/lost-found.webp',
    ogShare: '/assets/themes/christmas/og-share.webp',
    ogSharePng: '/assets/themes/christmas/og-share.png',
  }),
});
