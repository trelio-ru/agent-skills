// Most browser capabilities still use v1. The document selector contract is
// the generic v2 schema on every supported Google Editors host.
export function visualHostMarker(name, version = name === 'DOCUMENT_REFERENCE' ? 2 : 1) {
  return `export const VISUAL_${name}_API = 'trelio.visual-${name.toLowerCase().replaceAll('_', '-')}/v${version}';`;
}
