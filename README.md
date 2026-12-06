# KDu9 — Fallback automático de modelos (OpenCode)

Este pacote deixa o OpenCode trocar de modelo sozinho quando o modelo atual
estoura o limite (429 / quota / uso esgotado). Ele "castiga" o modelo que falhou
por alguns minutos, passa para o próximo modelo livre da fila, repete o pedido e
avisa numa janela sempre por cima.

## Arquivos deste pacote
- `kdu9-fallback.ts` — plugin de rotação (vai para `~/.config/opencode/plugins/`).
- `kdu9-fallback-aviso.sh` — janela de aviso por cima + voz opcional (vai para `~/.config/kdu9/`).
- `opencode-fallback.json` — configuração (fila, castigo, avisos) (vai para `~/.config/kdu9/`).
- `instalar-fallback.sh` — instala tudo com backup e valida.
- `SKILL.md` — instruções para o agente usar o fallback.

## Instalar (máquina atual)
```bash
bash instalar-fallback.sh
# ou para forçar/atualizar:
bash instalar-fallback.sh --forcar
```

## Requisitos
- OpenCode fechado antes de instalar/atualizar.

## Licença
GPL-3.0 (veja `LICENSE`).
