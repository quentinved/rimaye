# Sourced by package-app.sh: the App Store Connect key's path and ids from .asc.env, which is
# gitignored. Read line by line rather than sourced, because the key's path has spaces in it and
# the file may be written either way:
#
#   ASC_KEY=/Users/…/key/App Store Connect Auth Key.p8      (what package-app.sh reads)
#   set -gx ASC_KEY "/Users/…/key/App Store Connect Auth Key.p8"   (fish syntax)
#
# Anything already exported wins.
if [ -f "$root/.asc.env" ]; then
    while IFS= read -r line; do
        case $line in
            "set -gx ASC_"*)
                rest=${line#set -gx }
                name=${rest%% *}
                value=${rest#* }
                ;;
            ASC_*=*)
                name=${line%%=*}
                value=${line#*=}
                ;;
            *) continue ;;
        esac
        # Quotes around the value are fish's or the shell's, not part of the path.
        value=${value#\"}; value=${value%\"}
        value=${value#\'}; value=${value%\'}
        eval "[ -n \"\${$name:-}\" ]" || export "$name=$value"
    done < "$root/.asc.env"
fi
