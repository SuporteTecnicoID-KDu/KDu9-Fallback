---
name: kdu9-fallback-modelos
description: Instala, verifica, opera e conserta o fallback automático de modelos do OpenCode do KDu9 (rotação quando um modelo estoura limite/cota 429). Use ao configurar uma máquina nova (ex.: micro da recepção), quando o OpenCode travar por limite de uso, ou para checar/trocar a cadeia de modelos.
---

# KDu9 — Fallback automático de modelos (OpenCode)

Este pacote deixa o OpenCode trocar de modelo sozinho quando o modelo atual
estoura o limite (429 / quota / uso esgotado). Ele "castiga" o modelo que
falhou por alguns minutos, passa para o próximo modelo livre da fila, repete o
pedido e avisa numa janela sempre por cima. Foi isso que permitiu trabalhar o
dia inteiro trocando de modelo de tempo em tempo.

## Arquivos deste pacote

| Arquivo | Vai para | Para que serve |
|---|---|---|
| `kdu9-fallback.ts` | `~/.config/opencode/plugins/` | o plugin (cérebro da rotação) |
| `kdu9-fallback-aviso.sh` | `~/.config/kdu9/` | janela de aviso por cima + voz opcional |
| `opencode-fallback.json` | `~/.config/kdu9/` | configuração (fila, castigo, avisos) |
| `instalar-fallback.sh` | rodar no lugar | instala tudo com backup e valida |

Arquivos que o plugin cria sozinho depois:
- `~/.config/kdu9/opencode-fallback-estado.json` — quem está de castigo
- `~/.config/kdu9/opencode-fallback.log` — histórico

## Rotina 1 — Instalar (máquina atual)

0. Confirme que o OpenCode está **fechado** (ele lê o plugin ao abrir).
1. Entre nesta pasta e rode:
   ```bash
   bash instalar-fallback.sh
   ```
   - Faz backup com data de tudo que já existia.
   - **Não sobrescreve** o config se já houver um (use `--forcar` para trocar).
   - Valida o JSON e a sintaxe do script de aviso.
2. Abra o OpenCode e rode o comando `/kdu9-modelo status`.
   Deve aparecer `plugin: ativo` e a cadeia de modelos.

Se a máquina nunca teve o OpenCode configurado, crie antes a pasta:
`mkdir -p ~/.config/opencode/plugins`.

## Rotina 2 — Verificar se está funcionando

```bash
# 1) plugin no lugar e não vazio
ls -l ~/.config/opencode/plugins/kdu9-fallback.ts

# 2) config válido e fila
python3 -c 'import json;d=json.load(open("'"$HOME"'/.config/kdu9/opencode-fallback.json"));print(d["enabled"]);print("\n".join(d["chain"]))'

# 3) aviso executável e sem erro de sintaxe
bash -n ~/.config/kdu9/kdu9-fallback-aviso.sh && echo AVISO_OK

# 4) o OpenCode carregou o plugin hoje
tail -20 ~/.config/kdu9/opencode-fallback.log
```
No log deve aparecer uma linha `carregado (vX) — ativo, cadeia: ...`.

Teste real, sem esperar estourar:
- `/kdu9-modelo diag` → mostra o que ele considera "limite".
- `/kdu9-modelo simular` → finge um limite, troca de modelo e abre o aviso.
- `/kdu9-modelo aviso` → só testa a janela de aviso.
- `/kdu9-modelo status` → mostra castigos e a fila.

## Rotina 3 — Usar no dia a dia (dentro do OpenCode)

| Comando | O que faz |
|---|---|
| `/kdu9-modelo status` | fallback ativo, castigos e a fila |
| `/kdu9-modelo next` | vai para o próximo modelo livre agora |
| `/kdu9-modelo reset` | volta ao primeiro da fila e limpa os castigos |
| `/kdu9-modelo set provedor/modelo` | põe um modelo no começo da fila |
| `/kdu9-modelo simular` | finge um limite para testar a rotação |
| `/kdu9-modelo aviso` | só mostra a janela de aviso |
| `/kdu9-modelo diag` | explica o que conta como limite |
| `/compactar` | resume a conversa agora (economiza cota) |

O agente também pode chamar a ferramenta `kdu9_fallback` sozinho
(`action: status|next|reset|set|simular|diag|aviso|contexto|compactar`).

## Rotina 4 — Levar para o micro da recepção (192.168.15.9)

Regras que **não** podem ser quebradas:
- Não apagar nem sobrescrever `Agenda/Agendamentos/` (agendamentos, concluídos,
  reabertos) nem `Backups/`.
- Fazer backup dos arquivos que forem substituídos.
- Não copiar senhas nem arquivos privados para lugar nenhum.

Passo a passo (rodando da máquina master):
```bash
# Ajuste usuário/host conforme a recepção
DEST=KDu9-Recepcao@192.168.15.9
ARQ=/opt/Scripts/Progs/KDu9-Sw-Center/KDu9-Fallback

# 1) Enviar o pacote para uma pasta temporária da recepção
ssh "$DEST" 'mkdir -p ~/kdu9-fallback-pacote'
scp "$ARQ"/{SKILL.md,kdu9-fallback.ts,kdu9-fallback-aviso.sh,opencode-fallback.json,instalar-fallback.sh} \
    "$DEST":~/kdu9-fallback-pacote/

# 2) Instalar lá (com backup automático)
ssh "$DEST" 'bash ~/kdu9-fallback-pacote/instalar-fallback.sh'

# 3) Conferir
ssh "$DEST" 'ls -l ~/.config/opencode/plugins/kdu9-fallback.ts && bash -n ~/.config/kdu9/kdu9-fallback-aviso.sh && echo OK'
```
Depois, na recepção: fechar e abrir o OpenCode e rodar `/kdu9-modelo status`.

> Se preferir, mande o agente da recepção **ler este `SKILL.md`** e seguir a
> Rotina 1 — ele instala sozinho a partir desta pasta.

## Config (`opencode-fallback.json`)

| Campo | Padrão | Significado |
|---|---|---|
| `enabled` | `true` | liga/desliga o plugin |
| `chain` | lista | ordem dos modelos `provedor/modelo` (o 1º é o principal) |
| `blocked` | `[]` | modelos que **nunca** entram na fila |
| `ttlMinutes` | `120` | tempo máx. da sessão no fallback |
| `maxSwitches` | `20` | trocas por sessão antes de desistir |
| `retryDelayMs` | `5000` | espera antes de repetir no modelo novo |
| `cooldownMinutes` | `60` | castigo de cada modelo que estourou |
| `maxWaitMinutes` | `15` | espera máx. quando todos estão no limite |
| `aviso` | `true` | janela fixa por cima |
| `avisoContexto` | `150` | mensagens que disparam "hora de compactar" (`0` desliga) |
| `avisoScript` | caminho | script do aviso |
| `voz` | `false` | fala também em voz alta (KDu9-Voz) |

Fila que está em uso hoje (edite conforme os modelos disponíveis):
```
opencode/big-pickle
opencode/deepseek-v4.1-flash-free
opencode/mimo-v2.6-flash-free
opencode/flint-40b-free
opencode/hy4-flash-free
opencode/iceman-free
opencode/subq-savant-1.4-free
opencode/seaglass-alpha-free
opencode/tidepool-alpha-free
opencode/tinsel-alpha-free
```
Bloqueados hoje: `opencode/nemotron-3.5-lightning-free`,
`opencode/nemotron-3.5-super-vl-free`.

## Rotina 5 — Consertar quando não trocar

1. `/kdu9-modelo status` — veja se o plugin está `ativo` e quais modelos estão
   no castigo.
2. Veja o log: `tail -50 ~/.config/kdu9/opencode-fallback.log`.
3. Se o OpenCode reiniciou e o plugin não carregou:
   - confira se o arquivo existe em `~/.config/opencode/plugins/`;
   - confira se é `.ts` (não `.ts.bak`);
   - feche e abra o OpenCode.
4. Se todos estiverem no castigo: `/kdu9-modelo reset` limpa e volta ao 1º.
5. Se a janela de aviso não abrir: teste `bash ~/.config/kdu9/kdu9-fallback-aviso.sh de para motivo`
   e confira se `yad` (ou `kdialog`) está instalado.
6. Se um modelo da fila não existe mais, remova-o da `chain` no JSON e
   reinicie o OpenCode.

## Limites técnicos (não é bug)

- `experimental.model.resolve` só força troca dentro do mesmo provedor; entre
  provedores quem troca é o `switchModel` no evento de erro.
- Erro de **contexto cheio** não dispara troca de modelo — é resolvido pela
  compactação (`/compactar`).
- `next`/`set` manuais não abrem o aviso (você já sabe o que pediu).

## Regras de segurança do KDu9

- Nada de chaves, senhas ou arquivos pessoais neste pacote ou em `/etc/skel`.
- Ao mexer na recepção, **nunca** toque em `Agenda/Agendamentos/`.
- Sempre faça backup antes de substituir arquivo de outra máquina.
