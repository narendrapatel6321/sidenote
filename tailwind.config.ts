import type { Config } from 'tailwindcss';

export default {
  darkMode: 'class',
  content: [
    './sidepanel.html',
    './library.html',
    './viewer.html',
    './src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        paper: '#F8F5EF',
        ink: '#1F1E1C',
        accent: {
          DEFAULT: '#8C4A32',
          hover: '#733B26',
          soft: '#EADFD2',
          muted: '#F3ECE4',
        },
        warm: {
          DEFAULT: '#8C4A32',
          soft: '#F3ECE4',
        },
      },
      fontFamily: {
        sans: [
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'sans-serif',
        ],
        serif: ['Georgia', '"Iowan Old Style"', '"Palatino Linotype"', 'ui-serif', 'serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
} satisfies Config;
