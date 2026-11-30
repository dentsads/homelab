#!/bin/bash
set -e

# Named-volume mountpoints are created root-owned on first use because the
# image does not contain these subpaths. Hand them to the runtime user without
# recursing into the shared /data bind mounts (which are host-managed).
for dir in \
    /home/openchamber/.config/openchamber \
    /home/openchamber/.local/share/opencode \
    /home/openchamber/.local/state/opencode \
    /home/openchamber/.config/opencode \
    /home/openchamber/.ssh; do
    mkdir -p "$dir"
    chown openchamber:openchamber "$dir"
done
chown openchamber:openchamber \
    /home/openchamber/.config \
    /home/openchamber/.local \
    /home/openchamber/.local/share \
    /home/openchamber/.local/state 2>/dev/null || true

if [ -n "$GITHUB_SSH_PRIVATE_KEY_B64" ]; then
    mkdir -p /home/openchamber/.ssh && chmod 700 /home/openchamber/.ssh
    echo "$GITHUB_SSH_PRIVATE_KEY_B64" | base64 -d > /home/openchamber/.ssh/id_ed25519
    chmod 600 /home/openchamber/.ssh/id_ed25519
    ssh-keygen -y -f /home/openchamber/.ssh/id_ed25519 > /home/openchamber/.ssh/id_ed25519.pub
    chmod 644 /home/openchamber/.ssh/id_ed25519.pub
    chown -R openchamber:openchamber /home/openchamber/.ssh
    ssh-keyscan github.com >> /home/openchamber/.ssh/known_hosts 2>/dev/null
fi

if [ -S /var/run/docker.sock ]; then
    DOCKER_GID=$(stat -c '%g' /var/run/docker.sock)
    getent group "$DOCKER_GID" >/dev/null || groupadd -g "$DOCKER_GID" dockersock
    usermod -aG "$(getent group "$DOCKER_GID" | cut -d: -f1)" openchamber
fi

umask 002
exec su openchamber -c "export PATH=/opt/tools:/home/openchamber/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bun-node-fallback-bin; cd /home/openchamber && umask 002 && exec sh /home/openchamber/openchamber-entrypoint.sh"
