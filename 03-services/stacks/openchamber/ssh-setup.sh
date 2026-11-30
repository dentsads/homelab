#!/bin/bash
set -e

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
exec su openchamber -c "cd /home/openchamber && umask 002 && sh /home/openchamber/openchamber-entrypoint.sh"
