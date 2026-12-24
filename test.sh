#!/bin/sh
# Install what is missing, then run every automated test. Exits non-zero if anything fails.
set -e
cd "$(dirname "$0")"
. ./setup-web.sh
export MPLCONFIGDIR="$PWD/.cache/mpl"
mkdir -p "$MPLCONFIGDIR"
if ! cmp -s requirements.txt .cache/installed-requirements.txt || ! .venv/bin/python -c "import wntr, pytest" 2>/dev/null; then
  if [ ! -x .venv/bin/python ]; then
    for p in python3.12 python3.13 python3.14 python3; do
      command -v $p >/dev/null 2>&1 && break
    done
    $p -m venv .venv
  fi
  echo "Installing Python packages..."
  .venv/bin/python -m pip install -q --disable-pip-version-check --cache-dir .cache/pip -r requirements.txt
  cp requirements.txt .cache/installed-requirements.txt
fi

# The Python and web suites are independent, so run them together
.venv/bin/python -m pytest -q > .cache/python-tests.log 2>&1 &
python_tests=$!
status=0
(cd web && npm test --silent && npm run --silent build) || status=1
wait $python_tests || status=1
cat .cache/python-tests.log
[ $status -eq 0 ] && echo "All tests passed." || echo "Some tests failed." >&2
exit $status
