// Builds public/assets/site.css. After changing classes in any page, run: npm run css
module.exports = {
  content: ['./public/**/*.html', './public/assets/*.js', './public/assets/pages/*.js'],
  theme: {
    extend: {
      colors: { ink: '#07040F', ink2: '#0D0821', midnight: '#120B3A', volt: '#E8FF5A', lavender: '#B9B2F0', signal: '#FF4F5E', paper: '#F4F2FF' },
      fontFamily: { sans: ['"Space Grotesk"', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
    },
  },
  corePlugins: { container: false },
};
