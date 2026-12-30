/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{html,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        base: '#141418',
        surface: '#1C1C22',
        elevated: '#22222A',
        line: '#2B2B35',
        accent: '#7C5CFF',
        'accent-hover': '#8F73FF',
      },
      fontFamily: {
        sans: [
          '"Outfit Variable"',
          '"Outfit"',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'sans-serif',
        ],
        display: [
          '"Space Grotesk Variable"',
          '"Outfit Variable"',
          'system-ui',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono Variable"',
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Consolas',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
}
