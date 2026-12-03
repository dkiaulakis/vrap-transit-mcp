/**
 * Summer seasonal theme template.
 */
export const summerTheme = Object.freeze({
  id: 'summer',
  bodyClass: 'theme-summer',
  badgeKey: 'planner.seasonBadgeSummer',
  effects: Object.freeze({
    snow: false,
    festiveLights: false,
  }),
  cssVars: Object.freeze({
    '--theme-brand-primary': '#0F4C5C',
    '--theme-brand-hover': '#09333E',
    '--theme-accent': '#B45309',
    '--theme-hero-bg': 'linear-gradient(180deg, #F0F9FF 0%, #FEFCE8 100%)',
    '--theme-hero-art-bg': '#E0F2FE',
    '--theme-badge-bg': '#FFFFFF',
    '--theme-badge-border': '#93C5FD',
    '--theme-promo-bg': '#F0F9FF',
    '--theme-strip-bg': 'linear-gradient(180deg, #EFF6FF 0%, #FFFFFF 100%)',
  }),
  assets: Object.freeze({
    busHero: '/assets/themes/christmas/bus-hero.webp',
    aiAssistant: '/assets/themes/christmas/ai-assistant.webp',
    lostFound: '/assets/themes/christmas/lost-found.webp',
    ogShare: '/assets/themes/christmas/og-share.webp',
    ogSharePng: '/assets/themes/christmas/og-share.png',
  }),
});
