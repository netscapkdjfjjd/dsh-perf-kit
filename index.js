/**
 * Host half of dsh-perf-kit.
 *
 * Layout deferral, frame monitoring and automatic relief all run in the browser
 * (client.js), so the host side intentionally registers nothing: no services,
 * no tools, no listeners. It exists only so the bundle has a valid entry point.
 */
export function apply() {}
