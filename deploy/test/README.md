# Exercising the deploy script without a server

`vps-setup.sh` discovers how the target box is configured and generates from
what it finds, so most of what can go wrong is in that discovery — and none of
it needs a real server to test.

`mock-docker` stands in for `docker` and answers as four different boxes,
chosen with `SCENARIO`:

| SCENARIO  | The box it pretends to be                                   |
|-----------|-------------------------------------------------------------|
| `flags`   | Traefik configured by command-line flags (the common case)   |
| `labels`  | Traefik configured elsewhere; a routed service carries labels |
| `noacme`  | Traefik with no certificate resolver at all                   |
| `filecfg` | Traefik configured by `traefik.yml` (file provider)           |

Run one. **Point `APP_DIR` at a throwaway copy, never your working checkout** —
the script does `git reset --hard` on it:

    cp -r . /tmp/box && SCENARIO=flags APP_DIR=/tmp/box ENV_FILE=/tmp/box/env \
      PATH=$PWD/deploy/test:$PWD/deploy/test/..:$PATH \
      bash deploy/vps-setup.sh

`parse-test.sh` covers the discovery expressions on their own, including the
two cases that must return nothing rather than a plausible wrong name:

    bash deploy/test/parse-test.sh
