/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['layouts/**/*.html', 'content/**/*.md'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};
