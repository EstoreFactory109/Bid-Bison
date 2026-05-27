/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx,ts,tsx}"],
  // Disable preflight to avoid style conflicts with Ant Design's own CSS reset
  corePlugins: {
    preflight: false,
  },
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "Helvetica", "sans-serif"],
      },
      colors: {
        brand: {
          50: "#FEF3F2",
          100: "#FEE4E2",
          200: "#FECDCA",
          300: "#FDA29B",
          400: "#F97066",
          500: "#F04438",
          600: "#D92D20",
          700: "#B42318",
          800: "#912018",
          900: "#7A271A",
        },
        app: {
          bg: "#0F1014",
          surface: "#15171C",
          surfaceRaised: "#1C1D22",
          surfaceMuted: "#25262D",
          border: "#2C2E36",
          borderStrong: "#3A3D46",
          textPrimary: "#FFFFFF",
          textSecondary: "#D4D4D8",
          textMuted: "#A1A1AA",
          textDisabled: "#71717A",
        },
        status: {
          success: "#12B76A",
          warning: "#F79009",
          error: "#D92D20",
          info: "#2E90FA",
        },
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "6px",
        md: "8px",
        lg: "12px",
        xl: "16px",
      },
    },
  },
  plugins: [],
};
