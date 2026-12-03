/**
 * Standard non-holiday winter seasonal theme template.
 */
export const winterTheme = Object.freeze({
  id: 'winter',
  bodyClass: 'theme-winter',
  badgeKey: 'planner.seasonBadgeWinter',
  effects: Object.freeze({
    snow: true,
    festiveLights: false,
  }),
  cssVars: Object.freeze({
    '--theme-brand-primary': '#0E4D44',
    '--theme-brand-hover': '#093730',
    '--theme-accent': '#0F766E',
    '--theme-hero-bg': 'linear-gradient(180deg, #EBF3F7 0%, #F8FAFC 100%)',
    '--theme-hero-art-bg': '#D9ECEF',
    '--theme-badge-bg': '#FFFFFF',
    '--theme-badge-border': '#9FC9C2',
    '--theme-promo-bg': '#EDF6F4',
    '--theme-strip-bg': 'linear-gradient(180deg, #F0F8F7 0%, #FFFFFF 100%)',
  }),
  assets: Object.freeze({
    busHero: '/assets/winter-bus-hero.webp',
    aiAssistant: '/assets/winter-ai-assistant.webp',
    lostFound: '/assets/winter-lost-found.webp',
    ogShare: '/assets/og-share.webp',
    ogSharePng: '/assets/og-share.png',
  }),
});
