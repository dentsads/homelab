#!/bin/sh
# Populates the shared /tools volume consumed by the openchamber container.
# Runs in a throwaway Alpine container; binaries are static (glibc-compatible)
# because the openchamber image is Debian-based and lacks these tools.
set -eu

# The git wrapper is a local-only, gitignored file supplied by the deploy
# controller. Fail loudly instead of starting openchamber without it.
if [ ! -f /src/git-wrapper.sh ]; then
    echo "openchamber-tools: missing /src/git-wrapper.sh" >&2
    echo "openchamber-tools: ensure 03-services/stacks/openchamber/local/git-wrapper.sh exists on the deploy controller" >&2
    exit 1
fi

FORCE_TOOLS="${FORCE_TOOLS:-0}"
TOOLS_DIR="${TOOLS_DIR:-/tools}"
mkdir -p "$TOOLS_DIR"

# install_needed <name> -> 0 when the tool should (re)download.
install_needed() {
    [ "$FORCE_TOOLS" = "1" ] && return 0
    [ ! -x "$TOOLS_DIR/$1" ]
}

# fetch_verify <url> <sha256> <dest>
fetch_verify() {
    url="$1"
    expected="$2"
    dest="$3"
    tmp="$(mktemp)"
    wget -qO "$tmp" "$url"
    actual="$(sha256sum "$tmp" | cut -d' ' -f1)"
    if [ "$actual" != "$expected" ]; then
        echo "openchamber-tools: checksum mismatch for $url" >&2
        echo "  expected: $expected" >&2
        echo "  actual:   $actual" >&2
        rm -f "$tmp"
        exit 1
    fi
    mv "$tmp" "$dest"
    chmod 755 "$dest"
}

# busybox wget needs the CA bundle for HTTPS.
apk add --no-cache ca-certificates

CURL_VERSION=8.21.0
CURL_SHA256=e45ae1805ceb3f816e9768fbbaba05d98a2dc9c5577f66395f37660941d88e19

JQ_VERSION=1.7.1
JQ_SHA256=5942c9b0934e510ee61eb3e30273f1b3fe2590df93933a93d7c58b81d19c8ff5

GH_VERSION=2.67.0
GH_SHA256=d77623479bec017ef8eebadfefc785bafd4658343b3eb6d3f3e26fd5e11368d5

DOCKER_VERSION=27.5.1
DOCKER_SHA256=4f798b3ee1e0140eab5bf30b0edc4e84f4cdb53255a429dc3bbae9524845d640

ACT_VERSION=0.2.75
ACT_SHA256=4856dd522006d702acc8c72c3265752b1ab2be2dbd5580184aba19cec91f2651

if install_needed curl; then
    fetch_verify \
        "https://github.com/moparisthebest/static-curl/releases/download/v${CURL_VERSION}/curl-amd64" \
        "$CURL_SHA256" \
        "$TOOLS_DIR/curl"
fi

if install_needed jq; then
    fetch_verify \
        "https://github.com/jqlang/jq/releases/download/jq-${JQ_VERSION}/jq-linux-amd64" \
        "$JQ_SHA256" \
        "$TOOLS_DIR/jq"
fi

if install_needed gh; then
    tmpdir="$(mktemp -d)"
    fetch_verify \
        "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
        "$GH_SHA256" \
        "$tmpdir/gh.tgz"
    tar -xzf "$tmpdir/gh.tgz" -C "$tmpdir"
    mv "$tmpdir/gh_${GH_VERSION}_linux_amd64/bin/gh" "$TOOLS_DIR/gh"
    chmod 755 "$TOOLS_DIR/gh"
    rm -rf "$tmpdir"
fi

if install_needed docker; then
    tmpdir="$(mktemp -d)"
    fetch_verify \
        "https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_VERSION}.tgz" \
        "$DOCKER_SHA256" \
        "$tmpdir/docker.tgz"
    tar -xzf "$tmpdir/docker.tgz" -C "$tmpdir"
    mv "$tmpdir/docker/docker" "$TOOLS_DIR/docker"
    chmod 755 "$TOOLS_DIR/docker"
    rm -rf "$tmpdir"
fi

if install_needed act; then
    tmpdir="$(mktemp -d)"
    fetch_verify \
        "https://github.com/nektos/act/releases/download/v${ACT_VERSION}/act_Linux_x86_64.tar.gz" \
        "$ACT_SHA256" \
        "$tmpdir/act.tgz"
    tar -xzf "$tmpdir/act.tgz" -C "$tmpdir"
    mv "$tmpdir/act" "$TOOLS_DIR/act"
    chmod 755 "$TOOLS_DIR/act"
    rm -rf "$tmpdir"
fi

# Refresh the wrapper on every run; it is tiny and may change independently.
cp /src/git-wrapper.sh "$TOOLS_DIR/git"
chmod 755 "$TOOLS_DIR/git"

echo "openchamber-tools: tools ready in $TOOLS_DIR"
