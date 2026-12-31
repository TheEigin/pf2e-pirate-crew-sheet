/**
 * Compatibility entry for the port catalog.
 * Lists live in optional content packs; the engine reads them through the registry.
 */
import {
  builtinPort,
  builtinPortKeys,
  builtinPorts,
  builtinRegions
} from "../content/registry.mjs";

export function catalogPort(key) {
  return builtinPort(key);
}

export { builtinPorts, builtinPortKeys, builtinRegions };
