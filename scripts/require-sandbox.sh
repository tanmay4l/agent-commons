#!/usr/bin/env bash
# Both workflows run this before any test. It stops the run when bubblewrap cannot start, so no containment test is skipped.
set -euo pipefail
probe() { bwrap --unshare-all --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind-try /lib64 /lib64 -- /usr/bin/true; }
bwrap --version
if ! probe; then
  # Ubuntu 24.04 lets only programs with an AppArmor profile create user namespaces. Ubuntu ships such a profile for
  # bubblewrap and leaves it off. Loading it allows bubblewrap alone. The restriction stays on for everything else.
  if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2> /dev/null || true)" = 1 ]; then
    sudo apt-get install -y apparmor-profiles
    sudo apparmor_parser --replace /usr/share/apparmor/extra-profiles/bwrap-userns-restrict
  fi
  probe || { echo "::error::bubblewrap cannot create a user namespace on this runner, so the containment tests cannot run"; exit 1; }
fi
