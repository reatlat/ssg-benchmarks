/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    '_layouts/**/*.html',
    '_includes/**/*.html',
    '_pages/**/*.md',
    '_posts/**/*.md',
    '*.html',
    '*.md',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};
