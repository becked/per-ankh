import containerQueries from "@tailwindcss/container-queries";
import plugin from "tailwindcss/plugin";

/** @type {import('tailwindcss').Config} */
export default {
	content: ["./src/**/*.{html,js,svelte,ts}"],
	theme: {
		extend: {
			// The width at which the header row holds the navigation bar
			// (CloudHeader). The row measures 1097px signed in as a site admin,
			// with the featured tournament's full name. The other 7px are for the
			// wordmark's 𓉑. No font in the page's stack has it, so each OS draws
			// it from its own fonts, at its own width. Below this width the bar's
			// items move into the hamburger menu.
			screens: {
				nav: "1104px",
			},
			// Container sizes for @tailwindcss/container-queries. `wide` is just past
			// the 96rem wide track (PageLayout), so nothing on that track reaches
			// it: only a component on the full track of a wide display does. A
			// card grid there auto-fills at about the width its cards have on the
			// wide track, so the cards keep their size and a row holds more.
			//
			// The plugin's variants are emitted before the screen variants, so
			// `@wide:` loses to an `xl:` on the same property. Stack it on the
			// widest screen variant it overrides (`xl:@wide:grid-cols-4`), which
			// emits it inside that screen's block, after the rule it replaces.
			containers: {
				wide: "100rem",
			},
			colors: {
				// Channels live in src/app.css; the rgb(var(--x) / <alpha-value>)
				// wiring lets every token take Tailwind opacity modifiers (bg-tan/15).
				black: "rgb(var(--color-black) / <alpha-value>)",
				brown: "rgb(var(--color-brown) / <alpha-value>)",
				"dark-brown": "rgb(var(--color-dark-brown) / <alpha-value>)",
				orange: "rgb(var(--color-orange) / <alpha-value>)",
				tan: "rgb(var(--color-tan) / <alpha-value>)",
				"tan-hover": "rgb(var(--color-tan-hover) / <alpha-value>)",
				"tan-light": "rgb(var(--color-tan-light) / <alpha-value>)",
				white: "rgb(var(--color-white) / <alpha-value>)",
				yellow: "rgb(var(--color-yellow) / <alpha-value>)",
				"blue-gray": "rgb(var(--color-blue-gray) / <alpha-value>)",
				"border-gray": "rgb(var(--color-border-gray) / <alpha-value>)",
				gray: {
					200: "rgb(var(--color-gray-200) / <alpha-value>)",
				},
				// Dark-brown surface ramp
				surface: {
					DEFAULT: "rgb(var(--color-surface) / <alpha-value>)",
					deep: "rgb(var(--color-surface-deep) / <alpha-value>)",
					sunken: "rgb(var(--color-surface-sunken) / <alpha-value>)",
					"sunken-hover":
						"rgb(var(--color-surface-sunken-hover) / <alpha-value>)",
					hover: "rgb(var(--color-surface-hover) / <alpha-value>)",
					raised: "rgb(var(--color-surface-raised) / <alpha-value>)",
					"raised-hover":
						"rgb(var(--color-surface-raised-hover) / <alpha-value>)",
				},
				bright: "rgb(var(--color-bright) / <alpha-value>)",
				muted: "rgb(var(--color-muted) / <alpha-value>)",
				placeholder: "rgb(var(--color-placeholder) / <alpha-value>)",
				input: {
					DEFAULT: "rgb(var(--color-input) / <alpha-value>)",
					focus: "rgb(var(--color-input-focus) / <alpha-value>)",
				},
				"border-subtle": "rgb(var(--color-border-subtle) / <alpha-value>)",
				"border-tooltip": "rgb(var(--color-border-tooltip) / <alpha-value>)",
				track: "rgb(var(--color-track) / <alpha-value>)",
				success: {
					DEFAULT: "rgb(var(--color-success) / <alpha-value>)",
					surface: "rgb(var(--color-success-surface) / <alpha-value>)",
				},
				danger: {
					DEFAULT: "rgb(var(--color-danger) / <alpha-value>)",
					surface: "rgb(var(--color-danger-surface) / <alpha-value>)",
				},
			},
		},
	},
	plugins: [
		containerQueries,
		// The touch changes a tablet shares with a phone (#454): larger tap
		// targets and the map's long-press hint. A width can't say a screen is
		// touched, so these key on the primary pointer. Tailwind 4 ships this
		// variant under the same name.
		plugin(({ addVariant }) => {
			addVariant("pointer-coarse", "@media (pointer: coarse)");
		}),
	],
};
