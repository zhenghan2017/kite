import type { ITheme } from '@xterm/xterm';

export type ThemeId = 'dark' | 'graphite' | 'light';

export interface KiteTheme {
  id: ThemeId;
  name: string;
  metaThemeColor: string;
  isLight: boolean;
  vars: Record<string, string>;
  xterm: ITheme;
}

export const KITE_THEMES: Record<ThemeId, KiteTheme> = {
  dark: {
    id: 'dark',
    name: '深色',
    metaThemeColor: '#000000',
    isLight: false,
    vars: {
      '--kite-bg': '#000000',
      '--kite-surface': '#1c1c1e',
      '--kite-surface-2': '#2c2c2e',
      '--kite-bar': 'rgba(22, 22, 24, 0.86)',
      '--kite-terminal': '#0b0b0d',
      '--kite-border': 'rgba(255, 255, 255, 0.1)',
      '--kite-border-strong': 'rgba(255, 255, 255, 0.18)',
      '--kite-text': '#ffffff',
      '--kite-text-secondary': 'rgba(235, 235, 245, 0.65)',
      '--kite-muted': '#8e8e93',
      '--kite-accent': '#0a84ff',
      '--kite-accent-fg': '#ffffff',
      '--kite-accent-soft': 'rgba(10, 132, 255, 0.16)',
      '--kite-green': '#30d158',
      '--kite-warn': '#ff9f0a',
      '--kite-warn-soft': 'rgba(255, 159, 10, 0.14)',
      '--kite-danger': '#ff453a',
      '--kite-danger-soft': 'rgba(255, 69, 58, 0.14)',
      '--kite-fill-selected': 'rgba(255, 255, 255, 0.08)',
    },
    xterm: {
      background: '#0b0b0d',
      foreground: '#f2f2f7',
      cursor: '#0a84ff',
      cursorAccent: '#0b0b0d',
      selectionBackground: 'rgba(10, 132, 255, 0.32)',
      black: '#1c1c1e',
      red: '#ff453a',
      green: '#30d158',
      yellow: '#ffd60a',
      blue: '#0a84ff',
      magenta: '#bf5af2',
      cyan: '#64d2ff',
      white: '#d1d1d6',
      brightBlack: '#636366',
      brightRed: '#ff6961',
      brightGreen: '#4cd964',
      brightYellow: '#ffe620',
      brightBlue: '#409cff',
      brightMagenta: '#da8fff',
      brightCyan: '#70d7ff',
      brightWhite: '#ffffff',
    },
  },
  graphite: {
    id: 'graphite',
    name: '石墨',
    metaThemeColor: '#141416',
    isLight: false,
    vars: {
      '--kite-bg': '#141416',
      '--kite-surface': '#1f1f22',
      '--kite-surface-2': '#2c2c30',
      '--kite-bar': 'rgba(28, 28, 31, 0.88)',
      '--kite-terminal': '#18181b',
      '--kite-border': 'rgba(255, 255, 255, 0.09)',
      '--kite-border-strong': 'rgba(255, 255, 255, 0.16)',
      '--kite-text': '#f5f5f7',
      '--kite-text-secondary': 'rgba(235, 235, 245, 0.64)',
      '--kite-muted': '#8e8e93',
      '--kite-accent': '#0a84ff',
      '--kite-accent-fg': '#ffffff',
      '--kite-accent-soft': 'rgba(10, 132, 255, 0.16)',
      '--kite-green': '#30d158',
      '--kite-warn': '#ff9f0a',
      '--kite-warn-soft': 'rgba(255, 159, 10, 0.14)',
      '--kite-danger': '#ff453a',
      '--kite-danger-soft': 'rgba(255, 69, 58, 0.14)',
      '--kite-fill-selected': 'rgba(255, 255, 255, 0.07)',
    },
    xterm: {
      background: '#18181b',
      foreground: '#ececf0',
      cursor: '#0a84ff',
      cursorAccent: '#18181b',
      selectionBackground: 'rgba(10, 132, 255, 0.3)',
      black: '#27272a',
      red: '#ff5c57',
      green: '#5af78e',
      yellow: '#f3f99d',
      blue: '#57c7ff',
      magenta: '#ff6ac1',
      cyan: '#9aedfe',
      white: '#d4d4d8',
      brightBlack: '#71717a',
      brightRed: '#ff7a75',
      brightGreen: '#75f9a3',
      brightYellow: '#f7fab8',
      brightBlue: '#7ad4ff',
      brightMagenta: '#ff8cd0',
      brightCyan: '#b4f1fe',
      brightWhite: '#ffffff',
    },
  },
  light: {
    id: 'light',
    name: '浅色',
    metaThemeColor: '#f2f2f7',
    isLight: true,
    vars: {
      '--kite-bg': '#f2f2f7',
      '--kite-surface': '#ffffff',
      '--kite-surface-2': '#e5e5ea',
      '--kite-bar': 'rgba(249, 249, 249, 0.88)',
      '--kite-terminal': '#ffffff',
      '--kite-border': 'rgba(60, 60, 67, 0.12)',
      '--kite-border-strong': 'rgba(60, 60, 67, 0.22)',
      '--kite-text': '#000000',
      '--kite-text-secondary': 'rgba(60, 60, 67, 0.68)',
      '--kite-muted': '#8e8e93',
      '--kite-accent': '#007aff',
      '--kite-accent-fg': '#ffffff',
      '--kite-accent-soft': 'rgba(0, 122, 255, 0.12)',
      '--kite-green': '#34c759',
      '--kite-warn': '#ff9500',
      '--kite-warn-soft': 'rgba(255, 149, 0, 0.13)',
      '--kite-danger': '#ff3b30',
      '--kite-danger-soft': 'rgba(255, 59, 48, 0.12)',
      '--kite-fill-selected': 'rgba(0, 0, 0, 0.05)',
    },
    xterm: {
      background: '#ffffff',
      foreground: '#1c1c1e',
      cursor: '#007aff',
      cursorAccent: '#ffffff',
      selectionBackground: 'rgba(0, 122, 255, 0.22)',
      black: '#1c1c1e',
      red: '#d70015',
      green: '#248a3d',
      yellow: '#b25000',
      blue: '#007aff',
      magenta: '#8944ab',
      cyan: '#0071a4',
      white: '#c7c7cc',
      brightBlack: '#636366',
      brightRed: '#ff3b30',
      brightGreen: '#34c759',
      brightYellow: '#ff9500',
      brightBlue: '#0a84ff',
      brightMagenta: '#af52de',
      brightCyan: '#32ade6',
      brightWhite: '#1c1c1e',
    },
  },
};

export function applyTheme(themeId: ThemeId) {
  const theme = KITE_THEMES[themeId] || KITE_THEMES.dark;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) {
    root.style.setProperty(k, v);
  }
  root.style.colorScheme = theme.isLight ? 'light' : 'dark';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme.metaThemeColor);
  localStorage.setItem('kite_theme', theme.id);
}

export function getSavedTheme(): ThemeId {
  const saved = localStorage.getItem('kite_theme') as ThemeId | null;
  return saved && KITE_THEMES[saved] ? saved : 'dark';
}
