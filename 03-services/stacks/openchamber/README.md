# TODOS

Host prerequisites for `/data/workspaces` and `/data/opencode-worktrees`
(creation, group ownership, setgid, default ACLs) are automated in `host.yml`
and applied by `deploy_stack.yml`.

Things to configure:
- add github connection
- add github identity
- mount ~/.ssh into container for git ssh certs. add public key to github ssh keys
- ssh-keyscan github.com >> ~/.ssh/known_hosts