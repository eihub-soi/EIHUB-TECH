/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        canvas: '#F6F7F9',
        surface: '#FFFFFF',
        raised: '#ECEFF3',
        ink: {
          DEFAULT: '#111827',
          secondary: '#4B5565',
          muted: '#6B7280',
        },
        brand: {
          DEFAULT: '#0B1F4A',
          hover: '#163570',
          accent: '#1D4ED8',
          subtle: '#EFF6FF',
        },
        status: {
          positive: '#16A34A',
          warning: '#B45309',
          negative: '#DC2626',
        },
      },
      transitionTimingFunction: {
        snappy: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      boxShadow: {
        card: '0 1px 2px rgba(17, 24, 39, 0.04)',
        elevated: '0 4px 12px rgba(17, 24, 39, 0.06), 0 1px 2px rgba(17, 24, 39, 0.04)',
        dialog: '0 16px 40px rgba(17, 24, 39, 0.14)',
      },
    },
  },
  plugins: [],
};
