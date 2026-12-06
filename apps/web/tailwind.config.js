/** @type {import('tailwindcss').Config} */

// The brand ramp is measured, not picked by eye. Every pair the UI actually
// renders is asserted in apps/api/test/palette-contrast.spec.ts — change a
// value here and that test tells you which role stopped passing WCAG AA.
//
// The roles, and why the steps sit where they do:
//   600  solid fill under white text            4.94:1 on #fff  (AA normal)
//   700  hover/active fill, and brand text on a light surface
//   300  brand text on a dark surface          11.32:1 on surface-card
//   400  icons and borders on a dark surface
//   500  the original mark colour — decorative tints only, never under text
//
// Hover DARKENS (600 -> 700). The palette this replaced went the other way:
// `bg-[#558A02] hover:bg-[#74BA03] text-white` lifted the fill to #74BA03,
// where white text measures 2.40:1 — so every primary button in the app
// failed AA at the exact moment the pointer was on it, and failed it worse
// than at rest (4.18:1, itself under the 4.5 line).
const brand = {
  50: '#edf7f5',
  100: '#d9efeb',
  200: '#b5dfd8',
  300: '#7fcabf',
  400: '#3faea1',
  500: '#1c958b',
  600: '#157a74',
  700: '#0f5f5b',
  800: '#0f4c50',
  900: '#0b3b3e',
  950: '#082c2e',
};

const coral = {
  50: '#fef3ef',
  100: '#fce4dc',
  200: '#f8c5b5',
  400: '#f18c72',
  500: '#ee7457',
  600: '#c94f35',
  700: '#a83f29',
};

const paper = {
  50: '#fbf9f5',
  100: '#f6f3ee',
  200: '#ede8e0',
  300: '#e8e2d8',
};

// Deep clinical teal dark surfaces for dark mode.
const surface = {
  canvas: '#061a1b',
  card: '#0a2224',
  raised: '#0f2d30',
  border: '#173e42',
  muted: '#205156',
};

module.exports = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        brand,
        coral,
        paper,
        surface,
        // Semantic families (`indigo`, `blue`, `purple`, `red`, `emerald`, `amber`)
        // are deliberately left untouched so status chips and alerts keep their
        // real colours. Anything that means "the brand" names `brand-*` or `coral-*`.
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        serif: ['Iowan Old Style', 'Palatino Linotype', 'Palatino', 'Book Antiqua', 'Georgia', 'serif'],
      },
    },
  },
  plugins: [],
};
