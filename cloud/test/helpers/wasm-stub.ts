// Stand-in for a `.wasm` module import on Vitest's Node pool.
//
// `cloud/src/og-card/raster.ts` imports resvg's wasm as a module, which is how
// workerd compiles it at deploy time rather than at the first request. Node
// cannot resolve that import at all — wasm-bindgen's module declares an import
// of its own (`wbg`) that only a bundler supplies — so every unit test that
// reaches `src/index.ts`, which the route-table audits do, failed to even
// load the suite.
//
// The unit project aliases the specifier here (cloud/vitest.config.mts). No
// unit test rasterizes through `raster.ts`: the SVG builders' unit tests, such
// as og-card/card-svg.test.ts, build the SVG without it, and the rasterizer is
// exercised only by the integration tests in the workerd pool, where the real
// module import resolves. A unit test that did reach the rasterizer would
// get this and fail loudly at `initWasm`, which is the right outcome — the
// Node pool has no way to serve that import.
export default null;
