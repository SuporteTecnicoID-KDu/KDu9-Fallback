#!/usr/bin/env bash
# ===========================================================================
# KDu9 — instalador do fallback automático de modelo do OpenCode
# ---------------------------------------------------------------------------
# Copia (com backup) os arquivos desta pasta para o lugar certo:
#   kdu9-fallback.ts        -> ~/.config/opencode/plugins/
#   kdu9-fallback-aviso.sh  -> ~/.config/kdu9/
#   opencode-fallback.json  -> ~/.config/kdu9/   (só se ainda não existir)
#
# Uso:
#   bash instalar-fallback.sh            # instala / atualiza
#   bash instalar-fallback.sh --forcar   # também sobrescreve o config atual
#
# Não precisa de sudo. Não mexe em nenhuma outra pasta. Faz backup antes.
# ===========================================================================
set -u

ORIGEM="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST_PLUGINS="${HOME}/.config/opencode/plugins"
DEST_KDU9="${HOME}/.config/kdu9"
TS="$(date +%Y%m%d-%H%M%S)"
FORCAR=0
[ "${1:-}" = "--forcar" ] && FORCAR=1

falha() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }

[ -f "$ORIGEM/kdu9-fallback.ts" ] || falha "não achei kdu9-fallback.ts em $ORIGEM"
[ -f "$ORIGEM/kdu9-fallback-aviso.sh" ] || falha "não achei kdu9-fallback-aviso.sh em $ORIGEM"
[ -f "$ORIGEM/opencode-fallback.json" ] || falha "não achei opencode-fallback.json em $ORIGEM"

mkdir -p "$DEST_PLUGINS" "$DEST_KDU9" || falha "não consegui criar as pastas de destino"

# --- backup do que já existe ------------------------------------------------
cp -a "$DEST_PLUGINS/kdu9-fallback.ts" "$DEST_PLUGINS/kdu9-fallback.ts.BAK-$TS" 2>/dev/null || true
cp -a "$DEST_KDU9/kdu9-fallback-aviso.sh" "$DEST_KDU9/kdu9-fallback-aviso.sh.BAK-$TS" 2>/dev/null || true
cp -a "$DEST_KDU9/opencode-fallback.json" "$DEST_KDU9/opencode-fallback.json.BAK-$TS" 2>/dev/null || true

# --- plugin -----------------------------------------------------------------
cp -f "$ORIGEM/kdu9-fallback.ts" "$DEST_PLUGINS/kdu9-fallback.ts" || falha "falha ao copiar o plugin"
[ -s "$DEST_PLUGINS/kdu9-fallback.ts" ] || falha "plugin copiado vazio"

# --- script de aviso --------------------------------------------------------
cp -f "$ORIGEM/kdu9-fallback-aviso.sh" "$DEST_KDU9/kdu9-fallback-aviso.sh" || falha "falha ao copiar o aviso"
chmod +x "$DEST_KDU9/kdu9-fallback-aviso.sh" || falha "falha ao dar permissão no aviso"

# --- config -----------------------------------------------------------------
if [ ! -f "$DEST_KDU9/opencode-fallback.json" ] || [ "$FORCAR" = "1" ]; then
    cp -f "$ORIGEM/opencode-fallback.json" "$DEST_KDU9/opencode-fallback.json" || falha "falha ao copiar o config"
    ORIGEM_CONFIG="instalado do pacote"
else
    ORIGEM_CONFIG="mantido o que já existia (use --forcar para trocar)"
fi

# --- validações -------------------------------------------------------------
command -v python3 >/dev/null 2>&1 && {
    python3 - "$DEST_KDU9/opencode-fallback.json" <<'PY' >/dev/null 2>&1 || falha "config JSON inválido"
import json, sys
json.load(open(sys.argv[1]))
PY
}

# sintaxe do script de aviso
bash -n "$DEST_KDU9/kdu9-fallback-aviso.sh" || falha "script de aviso com erro de sintaxe"

# --- resumo -----------------------------------------------------------------
echo "OK — fallback instalado em $(hostname)"
echo "  plugin : $DEST_PLUGINS/kdu9-fallback.ts"
echo "  aviso  : $DEST_KDU9/kdu9-fallback-aviso.sh"
echo "  config : $DEST_KDU9/opencode-fallback.json ($ORIGEM_CONFIG)"
echo "  estado : $DEST_KDU9/opencode-fallback-estado.json (criado sozinho)"
echo "  log    : $DEST_KDU9/opencode-fallback.log"
echo
echo "Próximo passo: feche e abra o OpenCode e rode  /kdu9-modelo status"
