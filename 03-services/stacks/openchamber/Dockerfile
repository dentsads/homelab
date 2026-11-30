# syntax=docker/dockerfile:1
FROM ghcr.io/openchamber/openchamber:2.8.2

USER root

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl jq \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

ARG DOCKER_VERSION=27.5.1
RUN curl -fsSL "https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_VERSION}.tgz" \
  | tar -xz -C /usr/local/bin --strip-components=1 docker/docker

ARG ACT_VERSION=0.2.75
RUN curl -fsSL "https://github.com/nektos/act/releases/download/v${ACT_VERSION}/act_Linux_x86_64.tar.gz" \
  | tar -xz -C /usr/local/bin act

RUN mkdir -p /home/openchamber/.config/openchamber \
             /home/openchamber/.local/share/opencode \
             /home/openchamber/.local/state/opencode \
             /home/openchamber/.config/opencode \
             /home/openchamber/.ssh \
             /home/openchamber/workspaces \
  && chown -R openchamber:openchamber /home/openchamber/.config /home/openchamber/.local /home/openchamber/.ssh /home/openchamber/workspaces

COPY local/git-wrapper.sh /usr/local/bin/git
RUN chmod 755 /usr/local/bin/git

COPY ssh-setup.sh /home/openchamber/ssh-setup.sh
RUN chmod +x /home/openchamber/ssh-setup.sh \
  && chown openchamber:openchamber /home/openchamber/ssh-setup.sh

USER root
ENTRYPOINT ["sh", "/home/openchamber/ssh-setup.sh"]
