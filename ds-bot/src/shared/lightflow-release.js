// Pinned to the SHA256SUMS published with KonghaYao/lightflow v0.5.0.
// Only these constants enter shell commands. Never interpolate server or chat text.
export const LIGHTFLOW_RELEASE = 'https://github.com/KonghaYao/lightflow/releases/tag/v0.5.0'
const assets = {
  'linux-x64': ['x86_64-unknown-linux-gnu', 'fb621c2d0ab7807d6bc8b585e078dc629e573c5b9cc0bc8e35603d6baaf2e090'],
  'linux-arm64': ['aarch64-unknown-linux-gnu', '58a28ca2c18b6e9097d4a59ca7a0cabd7addf9deb0ef52bfaeb19bf63b5191f1'],
  'darwin-arm64': ['aarch64-apple-darwin', '5a5b12d3dca6fd23ba6a219264f0359e3fb3e8da81db4a16edaec138ca5051ff'],
}

export function lightflowAsset(host) {
  if (typeof host !== 'string' || !Object.hasOwn(assets, host)) return null
  const [target, sha] = assets[host]
  return { url: `https://github.com/KonghaYao/lightflow/releases/download/v0.5.0/lightflow-0.5.0-${target}.tar.gz`, sha }
}

export function lightflowInstallCommand(host) {
  const asset = lightflowAsset(host)
  if (!asset) return null
  const { url, sha } = asset
  const check = host === 'darwin-arm64' ? 'shasum -a 256' : 'sha256sum'
  return [
    '(',
    'set -eu',
    'tmp=$(mktemp -d)',
    "trap 'rm -rf \"$tmp\"' EXIT",
    'bin="$HOME/.local/bin/lightflow"',
    'if [ -e "$bin" ] || [ -L "$bin" ]; then echo "$bin already exists" >&2; exit 1; fi',
    `curl -fsSL -o "$tmp/lightflow.tar.gz" ${url}`,
    `echo "${sha}  $tmp/lightflow.tar.gz" | ${check} -c -`,
    'tar -xzf "$tmp/lightflow.tar.gz" -C "$tmp" lightflow',
    'mkdir -p "$HOME/.local/bin"',
    'install -m 755 "$tmp/lightflow" "$bin"',
    '"$bin" workflow list',
    ')',
  ].join('\n')
}
