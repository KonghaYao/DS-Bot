// The entry the local web host mounts instead of ./plugin.js.
//
// plugin.js imports the host inside `apply` on purpose: a host module that fails to load
// (a dependency the host resolves to another version, #1237) then fails that entry's
// activation instead of its import, so DSH still serves the browser half. That laziness
// also hides the host's modules from DSH's HMR, which replaces only the entry's static
// imports. This entry imports the host statically, so an edit below src/host/ reloads the
// running plugin in place; only local development mounts it (app/dev-web.mjs), and only
// there does a failed host import take the entry down with it.
import { name, inject } from '../src/host/entry.js'
import '../index.js'
import { apply as applyHost } from '../plugin.js'

export { name, inject }

export function apply(ctx, config = {}) {
  return applyHost(ctx, config)
}
