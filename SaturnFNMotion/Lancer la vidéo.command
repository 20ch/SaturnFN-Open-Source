#!/bin/zsh
cd -- "${0:A:h}"
# Homebrew's Node takes precedence over an older system installation.
if [[ -x /opt/homebrew/bin/node ]]; then
  export PATH="/opt/homebrew/bin:$PATH"
fi
if [[ ! -d node_modules ]]; then
  npm install || exit 1
fi
npm run dev
