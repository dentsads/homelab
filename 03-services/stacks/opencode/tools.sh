#!/bin/sh
# Runtime tooling for the official opencode image (Alpine, root).
# Installs packages and downloads pinned tools, verifies checksums, then hands
# off to ssh-setup.sh which execs the `opencode` server.
set -eu

if [ ! -f /opt/custom/git-wrapper.sh ]; then
    echo "opencode-tools: missing /opt/custom/git-wrapper.sh" >&2
    echo "opencode-tools: ensure 03-services/stacks/opencode/local/git-wrapper.sh exists on the deploy controller" >&2
    exit 1
fi

need_apk=0
for cmd in bash curl git jq ssh-keygen wget getent; do
    command -v "$cmd" >/dev/null 2>&1 || need_apk=1
done
[ -f /usr/share/zoneinfo/Europe/Berlin ] || need_apk=1
if [ "$need_apk" -eq 1 ]; then
    apk add --no-cache \
        bash ca-certificates curl git jq openssh-client wget musl-utils tzdata
fi

GH_VERSION=2.67.0
GH_SHA256=d77623479bec017ef8eebadfefc785bafd4658343b3eb6d3f3e26fd5e11368d5

DOCKER_VERSION=27.5.1
DOCKER_SHA256=4f798b3ee1e0140eab5bf30b0edc4e84f4cdb53255a429dc3bbae9524845d640

ACT_VERSION=0.2.75
ACT_SHA256=4856dd522006d702acc8c72c3265752b1ab2be2dbd5580184aba19cec91f2651

UV_VERSION=0.13.10
MODAL_VERSION=1.7.0

# fetch_verify <url> <sha256> <dest>
fetch_verify() {
    url="$1"
    expected="$2"
    dest="$3"
    tmp="$(mktemp)"
    curl -fsSL "$url" -o "$tmp"
    actual="$(sha256sum "$tmp" | cut -d' ' -f1)"
    if [ "$actual" != "$expected" ]; then
        echo "opencode-tools: checksum mismatch for $url" >&2
        echo "  expected: $expected" >&2
        echo "  actual:   $actual" >&2
        rm -f "$tmp"
        exit 1
    fi
    mv "$tmp" "$dest"
    chmod 755 "$dest"
}

if [ ! -x /usr/local/bin/gh ]; then
    tmpdir="$(mktemp -d)"
    fetch_verify \
        "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
        "$GH_SHA256" \
        "$tmpdir/gh.tgz"
    tar -xzf "$tmpdir/gh.tgz" -C "$tmpdir"
    mv "$tmpdir/gh_${GH_VERSION}_linux_amd64/bin/gh" /usr/local/bin/gh
    chmod 755 /usr/local/bin/gh
    rm -rf "$tmpdir"
fi

if [ ! -x /usr/local/bin/docker ]; then
    tmpdir="$(mktemp -d)"
    fetch_verify \
        "https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_VERSION}.tgz" \
        "$DOCKER_SHA256" \
        "$tmpdir/docker.tgz"
    tar -xzf "$tmpdir/docker.tgz" -C "$tmpdir"
    mv "$tmpdir/docker/docker" /usr/local/bin/docker
    chmod 755 /usr/local/bin/docker
    rm -rf "$tmpdir"
fi

if [ ! -x /usr/local/bin/act ]; then
    tmpdir="$(mktemp -d)"
    fetch_verify \
        "https://github.com/nektos/act/releases/download/v${ACT_VERSION}/act_Linux_x86_64.tar.gz" \
        "$ACT_SHA256" \
        "$tmpdir/act.tgz"
    tar -xzf "$tmpdir/act.tgz" -C "$tmpdir"
    mv "$tmpdir/act" /usr/local/bin/act
    chmod 755 /usr/local/bin/act
    rm -rf "$tmpdir"
fi

if [ ! -x /root/.local/bin/uv ] || [ ! -x /root/.local/bin/modal ]; then
    curl -LsSf "https://astral.sh/uv/${UV_VERSION}/install.sh" | sh
    /root/.local/bin/uv tool install "modal==${MODAL_VERSION}"
fi

cp /opt/custom/git-wrapper.sh /usr/local/bin/git
chmod 755 /usr/local/bin/git

exec sh /opt/custom/ssh-setup.sh "$@"
