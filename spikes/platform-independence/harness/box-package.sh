#!/bin/sh
# Find the installed Box package, or say why not.
#
# Two checks needed it and each looked in exactly one place: $HOME/.strands/box/packages/<id>/.
# That is where Box's own installer puts things, and it is NOT where the Homebrew cask puts them --
# the cask installs into /opt/homebrew/Caskroom/box/<version>/. So on a Homebrew machine both checks
# failed with "no Box package found", which reads exactly like a claim that has gone stale. It took a
# detour through two citations in ADR-0020 to discover it meant neither.
#
# That is the failure this repository keeps meeting: an absence that looks like a finding. So the
# search covers the known locations, and when nothing matches it prints every one it tried.
#
# TWO levels, because the two callers need different ones and conflating them is its own bug:
#
#   BOX_PACKAGE            the package root   holds strands-box-contain-trampoline
#   BOX_PACKAGE_RESOURCES  root/resources      holds packs/, config.toml, policies/
#
#   . ./box-package.sh && box_package || printf '%s\n' "$BOX_PACKAGE_ERROR"

box_package() {
    # 1. Explicit first, so a person can always override the search.
    for candidate in "${1:-}" "${BOX_PACKAGE_OVERRIDE:-}"; do
        [ -n "$candidate" ] || continue
        _box_package_accept "$candidate" && return 0
    done

    # 2. Box's own installer.
    for candidate in "${HOME:-/nonexistent}"/.strands/box/packages/*/; do
        _box_package_accept "$candidate" && return 0
    done

    # 3. The Homebrew cask, newest version first. Box ships as a cask, so this is the common case
    #    on a developer machine and was the one location missing.
    for root in /opt/homebrew/Caskroom/box /usr/local/Caskroom/box; do
        [ -d "$root" ] || continue
        for candidate in $(ls -d "$root"/*/ 2>/dev/null | sort -r); do
            _box_package_accept "$candidate" && return 0
        done
    done

    # 4. Formulae and hand-unpacked releases, which is how a Linux host gets it.
    for candidate in /usr/local/lib/box /opt/box /usr/lib/box; do
        _box_package_accept "$candidate" && return 0
    done

    BOX_PACKAGE_ERROR="no Box package found. Looked in:
  the argument passed to box_package, and \$BOX_PACKAGE_OVERRIDE
  \$HOME/.strands/box/packages/*/
  /opt/homebrew/Caskroom/box/*/
  /usr/local/Caskroom/box/*/
  /usr/local/lib/box, /opt/box, /usr/lib/box
Install Box, or pass its directory as the argument."
    return 1
}

# A candidate may be the package root or its resources directory, because callers and installers
# differ on which they think of as "the package". Normalise to the root, then require it to LOOK
# like Box rather than merely exist -- an empty ~/.strands/box/packages/ would otherwise match and
# every later assertion would fail for a reason nobody could see.
_box_package_accept() {
    _cand=${1%/}
    [ -n "$_cand" ] || return 1
    [ -d "$_cand" ] || return 1
    case "$_cand" in
        */resources) _cand=$(dirname "$_cand") ;;
    esac

    if [ -d "$_cand/resources/packs" ] || [ -e "$_cand/resources/config.toml" ]; then
        :
    elif [ -d "$_cand/packs" ] || [ -e "$_cand/config.toml" ]; then
        :
    else
        return 1
    fi

    BOX_PACKAGE=$_cand
    if [ -d "$_cand/resources" ]; then
        BOX_PACKAGE_RESOURCES=$_cand/resources
    else
        BOX_PACKAGE_RESOURCES=$_cand
    fi
    return 0
}
