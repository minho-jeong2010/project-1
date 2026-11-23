export const DEFAULT_ACCENT_COLOR = '#E84A27';

export const PRESET_THEME_COLORS = [
  {name: '스튜디오 버밀리온', hex: '#E84A27'},
  {name: '에메랄드 민트', hex: '#10B981'},
  {name: '코발트 블루', hex: '#2563EB'},
  {name: '바이올렛', hex: '#7C3AED'},
  {name: '크림슨 로즈', hex: '#E11D48'},
  {name: '앰버 골드', hex: '#D97706'},
] as const;

function parseHex(hex: string): {r: number; g: number; b: number} {
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return {r: 232, g: 74, b: 39};
  }
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

export function getColorLuminance(hex: string): number {
  const {r, g, b} = parseHex(hex);
  const srgb = [r, g, b].map((c) => {
    const n = c / 255;
    return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
}

export function isLightColor(hex: string): boolean {
  return getColorLuminance(hex) > 0.28;
}

export function hexToRgba(hex: string, alpha: number): string {
  const {r, g, b} = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getAccessibleForeground(hex: string): '#FFFFFF' | '#0B0D10' {
  return getColorLuminance(hex) > 0.45 ? '#0B0D10' : '#FFFFFF';
}

export function applyCustomAccentTheme(accentHex: string, customBgHex?: string | null): void {
  const {r, g, b} = parseHex(accentHex);
  const safeHex = toHex(r, g, b);
  const hoverHex = toHex(r * 0.86, g * 0.86, b * 0.86);
  const fgHex = getAccessibleForeground(safeHex);

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--brand-accent', safeHex);
  rootStyle.setProperty('--brand-accent-hover', hoverHex);
  rootStyle.setProperty('--brand-accent-fg', fgHex);
  rootStyle.setProperty('--brand-accent-soft', `rgba(${r}, ${g}, ${b}, 0.14)`);

  if (customBgHex && /^#[0-9a-fA-F]{6}$/.test(customBgHex)) {
    rootStyle.setProperty('--custom-canvas-bg', customBgHex);
  } else {
    rootStyle.removeProperty('--custom-canvas-bg');
  }
}
