#!/usr/bin/env bash
# KDu9 — aviso fixo (sempre por cima) quando o modelo do OpenCode troca sozinho.
# Uso: kdu9-fallback-aviso.sh "<modelo antigo>" "<modelo novo>" "<motivo>"
#
# Mostra uma janela que fica aberta até você clicar em Entendi, acima das
# outras janelas; se a janela falhar, cai para notificação crítica.
# Config: ~/.config/kdu9/opencode-fallback.json (campos "aviso" e "voz").

set -u

DE="${1:-modelo anterior}"
PARA="${2:-modelo novo}"
MOTIVO="${3:-limite do provedor}"
MODO="${4:-troca}"
SES="${5:-}"

CONF="${HOME}/.config/kdu9/opencode-fallback.json"
LOG="${HOME}/.config/kdu9/opencode-fallback.log"
LOG_AVISO="/tmp/kdu9-fallback-aviso.log"
PIDFILE="/run/user/$(id -u)/kdu9-fallback-aviso.pid"

ler_campo() {
    python3 - "$CONF" "$1" <<'PY' 2>/dev/null
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print(""); raise SystemExit
v = d.get(sys.argv[2])
print("" if v is None else (str(v).lower() if isinstance(v, bool) else v))
PY
}

[ "$(ler_campo aviso)" = "false" ] && exit 0

logar() {
    printf '%s aviso: %s\n' "$(date -Iseconds)" "$*" >>"$LOG" 2>/dev/null
    printf '%s %s\n' "$(date -Iseconds)" "$*" >>"$LOG_AVISO" 2>/dev/null
}

logar "troca ${DE} -> ${PARA} (${MOTIVO})"

# Voz (opcional): "voz": true no config. Fala a mesma informação do aviso.
if [ "$(ler_campo voz)" = "true" ] && [ -x /opt/Scripts/Progs/KDu9-Sw-Center/KDu9-Voz/kdu-falar.sh ]; then
    ( source /opt/Scripts/Progs/KDu9-Sw-Center/KDu9-Voz/kdu-falar.sh >/dev/null 2>&1
      kdu_falar "Troquei de modelo automaticamente. Agora usando ${PARA##*/}." >/dev/null 2>&1
    ) &
fi

# Um aviso por vez: trava para os disparos simultâneos não empilharem janelas.
exec 9>"/run/user/$(id -u)/kdu9-fallback-aviso.lock" 2>/dev/null || true
if command -v flock >/dev/null 2>&1; then flock -w 3 9 || exit 0; fi

# Se já existe um aviso na tela, fecha o antigo para não empilhar.
# Só mexe em processos yad/kdialog (nunca no shell ou no OpenCode).
for p in $(pgrep -x yad 2>/dev/null); do
    tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | grep -q 'KDu9' && kill "$p" 2>/dev/null
done
for p in $(pgrep -x kdialog 2>/dev/null); do
    tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | grep -q 'KDu9' && kill "$p" 2>/dev/null
done
if [ -f "$PIDFILE" ]; then
    OLD=$(cat "$PIDFILE" 2>/dev/null)
    [ -n "${OLD:-}" ] && kill "$OLD" 2>/dev/null
fi
sleep 0.3

TITULO="KDu9 — troca automática de modelo"
if [ "$MODO" = "esgotado" ]; then
    TITULO="KDu9 — todos os modelos no limite"
    TEXTO="<b>Todos os modelos da lista estouraram o limite.</b>

Último que falhou: <tt>${DE}</tt>
Situação: ${PARA}
Detalhe: ${MOTIVO}

Isto é um aviso: o OpenCode não está conseguindo continuar agora. Esta janela fica por cima até você fechar."
elif [ "$MODO" = "contexto" ]; then
    TITULO="KDu9 — hora de compactar a conversa"
    TEXTO="<b>A conversa está grande: ${PARA}.</b>

Cada mensagem reenvia o histórico inteiro, então a cota acaba mais rápido e o modelo fica mais lento.

Sugestão: rode <tt>/compactar</tt> (ou clique em Compactar agora) para resumir este papo, ou comece uma <b>sessão nova</b> no próximo assunto.

Esta janela fica por cima até você fechar."
else
    TEXTO="<b>O modelo atual parou de responder por limite.</b>

De: <tt>${DE}</tt>
Para: <tt>${PARA}</tt>
Motivo: ${MOTIVO}

O OpenCode já está usando o novo modelo. Esta janela fica por cima até você fechar."
fi

# 1ª escolha: yad fixo, sempre por cima, sem tempo para fechar sozinho.
if command -v yad >/dev/null 2>&1; then
    BOTOES=(--button="Entendi:0" --button="Abrir log:1")
    if [ "$MODO" = "contexto" ] && [ -n "$SES" ]; then
        BOTOES=(--button="Compactar agora:2" "${BOTOES[@]}")
    fi
    yad --title="$TITULO" \
        --text="$TEXTO" \
        --on-top --sticky --center --no-escape \
        --width=560 --text-align=left \
        --image=dialog-warning \
        "${BOTOES[@]}" \
        >>"$LOG_AVISO" 2>&1 &
    echo $! >"$PIDFILE"
    RC=0
    wait $! || RC=$?
    rm -f "$PIDFILE"
    if [ "$RC" -eq 1 ]; then
        xdg-open "$LOG" >/dev/null 2>&1 &
    fi
    if [ "$RC" -eq 2 ] && [ -n "$SES" ]; then
        logar "compactação pedida pelo botão (sessão ${SES})"
        if command -v opencode >/dev/null 2>&1; then
            opencode api post "/api/session/${SES}/compact" --data '{}' >>"$LOG_AVISO" 2>&1
            notify-send -u normal -a "KDu9 OpenCode" -i dialog-information \
                "Compactação pedida" "A conversa será resumida no próximo ponto seguro." 2>/dev/null
        else
            notify-send -u critical -a "KDu9 OpenCode" \
                "Não achei o opencode" "Rode: opencode api post /api/session/${SES}/compact --data '{}'" 2>/dev/null
        fi
    fi
    exit 0
fi

# 2ª escolha: kdialog por cima (segura a janela aberta até fechar).
if command -v kdialog >/dev/null 2>&1; then
    kdialog --title "$TITULO" --msgbox "$(printf '%s\n\nDe: %s\nPara: %s\nMotivo: %s' \
        "O modelo atual parou de responder por limite. O OpenCode já está usando o novo modelo." \
        "$DE" "$PARA" "$MOTIVO")" >>"$LOG_AVISO" 2>&1 &
    echo $! >"$PIDFILE"
    wait $! 2>/dev/null
    rm -f "$PIDFILE"
    exit 0
fi

# 3ª escolha: notificação crítica (fica no histórico até ser dispensada).
if command -v notify-send >/dev/null 2>&1; then
    notify-send -u critical -a "KDu9 OpenCode" -i dialog-warning \
        "$TITULO" "De ${DE} para ${PARA} (${MOTIVO}). O OpenCode já está no modelo novo." \
        >>"$LOG_AVISO" 2>&1
    exit 0
fi

logar "sem yad/kdialog/notify-send disponível"
exit 0
