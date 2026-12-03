/**
 * Default holiday Christmas seasonal theme template.
 */
export const christmasTheme = Object.freeze({
  id: 'christmas',
  bodyClass: 'theme-christmas',
  badgeKey: 'planner.seasonBadgeChristmas',
  effects: Object.freeze({
    snow: true,
    festiveLights: true,
  }),
  cssVars: Object.freeze({
    '--theme-brand-primary': '#0E4D44',
    '--theme-brand-hover': '#093730',
    '--theme-accent': '#9F1239',
    '--theme-hero-bg': 'linear-gradient(180deg, #EAF4F2 0%, #F7FAF9 100%)',
    '--theme-hero-art-bg': '#DCEEEB',
    '--theme-badge-bg': '#FFFFFF',
    '--theme-badge-border': '#8FC0B7',
    '--theme-promo-bg': '#EDF6F4',
    '--theme-strip-bg': 'linear-gradient(180deg, #E8F3F1 0%, #FFFFFF 100%)',
  }),
  assets: Object.freeze({
    busHero: '/assets/themes/christmas/bus-hero.webp',
    aiAssistant: '/assets/themes/christmas/ai-assistant.webp',
    lostFound: '/assets/themes/christmas/lost-found.webp',
    ogShare: '/assets/themes/christmas/og-share.webp',
    ogSharePng: '/assets/themes/christmas/og-share.png',
  }),
});
