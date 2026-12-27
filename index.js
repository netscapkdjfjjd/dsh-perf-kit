/**
 * Host half of dsh-perf-kit.
 *
 * Rendering deferral, motion relief and local diagnostics run in the browser
 * (client.js), so the host side intentionally registers nothing: no services,
 * no tools, no listeners. It exists only so the bundle has a valid entry point.
 */
export function apply() {}
