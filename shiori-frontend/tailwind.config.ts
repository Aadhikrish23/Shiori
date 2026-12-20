// Tailwind 4 reads tokens, fonts and the dark variant from src/index.css (@theme, @custom-variant).
// This file is kept for tooling that still looks for it; change design tokens in index.css and DESIGN.md.
import type { Config } from "tailwindcss";

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {},
  },
  plugins: [],
} satisfies Config;
