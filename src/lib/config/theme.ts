/**
 * The app's page background, as a hex literal.
 *
 * `--color-blue-gray` in src/app.css is the definition — `bg-blue-gray`
 * resolves it, and every surface in the ladder above it sits on it. This is
 * the same colour for a consumer that has no stylesheet to resolve a variable
 * against, such as the `theme-color` meta tag, whose `content` attribute is
 * read before any CSS is (THEME_COLOR in $lib/page-meta), or the ECharts
 * canvas ground, which is painted from a config object (CHART_THEME in
 * ./charts). Each kept its own copy before; a chart whose ground is a shade
 * off the page it sits on is the drift this ends.
 *
 * Its own module, and not a constant in ./charts, so the meta tag can read it
 * without pulling the chart palettes and the baked yield-colour table into
 * every route's bundle.
 */
export const PAGE_BACKGROUND = "#211a12";
