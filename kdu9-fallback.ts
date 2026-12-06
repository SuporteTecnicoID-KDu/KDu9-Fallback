// KDu9 — fallback automático de modelo para o OpenCode (V2)
//
// Quando o provedor do modelo atual devolve erro de limite (429 / quota / uso
// esgotado), este plugin:
//   1) marca aquele modelo em "castigo" (cooldown) e troca a sessão para o
//      próximo modelo da cadeia que ainda está livre;
//   2) força esse modelo nas requisições seguintes (experimental.model.resolve);
//   3) mostra uma janela fixa, sempre por cima, avisando a troca;
//   4) se TODOS os modelos estiverem no limite, espera o primeiro que voltar
//      (ou avisa e devolve o erro, se a espera for longa).
//
// Config: ~/.config/kdu9/opencode-fallback.json
// Estado: ~/.config/kdu9/opencode-fallback-estado.json  (cooldowns)
// Log:    ~/.config/kdu9/opencode-fallback.log
//
// No TUI: /kdu9-modelo status | next | reset | set provedor/modelo | diag | aviso | simular

import { Plugin } from "@opencode/plugin"

type ModelRef = { providerID: string; id: string; variant?: string }
type ChainEntry = { providerID: string; id: string }
type SessionState = {
  providerID: string
  id: string
  at: number
  switches: number
  from: string
}

const DEFAULT_CHAIN = [
  "opencode/big-pickle",
  "opencode/deepseek-v4.1-flash-free",
  "opencode/mimo-v2.6-flash-free",
  "opencode/flint-40b-free",
  "opencode/nemotron-3.5-lightning-free",
  "opencode/hy4-flash-free",
  "opencode/iceman-free",
  "opencode/subq-savant-1.4-free",
  "opencode/seaglass-alpha-free",
  "opencode/tidepool-alpha-free",
  "opencode/tinsel-alpha-free",
]

const HOME = process.env.HOME ?? ""
const CONFIG_FILE = process.env.KDU9_FALLBACK_CONFIG ?? `${HOME}/.config/kdu9/opencode-fallback.json`
const STATE_FILE = `${HOME}/.config/kdu9/opencode-fallback-estado.json`
const DEFAULT_LOG = `${HOME}/.config/kdu9/opencode-fallback.log`

type Config = {
  enabled: boolean
  chain: ChainEntry[]
  ttlMinutes: number
  maxSwitches: number
  retryDelayMs: number
  cooldownMinutes: number
  maxWaitMinutes: number
  logFile: string
  aviso: boolean
  avisoScript: string
  blocked: ChainEntry[]
  avisoContexto: number
}

function parseModel(text: string): ChainEntry | null {
  const raw = String(text ?? "").trim()
  const cut = raw.indexOf("/")
  if (cut <= 0 || cut === raw.length - 1) return null
  return { providerID: raw.slice(0, cut), id: raw.slice(cut + 1) }
}

function modelKey(m: { providerID: string; id: string }): string {
  return `${m.providerID}/${m.id}`
}

function baseConfig(): Config {
  return {
    enabled: true,
    chain: DEFAULT_CHAIN.map(parseModel).filter((m): m is ChainEntry => !!m),
    ttlMinutes: 120,
    maxSwitches: 20,
    retryDelayMs: 5000,
    cooldownMinutes: 60,
    maxWaitMinutes: 15,
    logFile: DEFAULT_LOG,
    aviso: true,
    avisoScript: `${HOME}/.config/kdu9/kdu9-fallback-aviso.sh`,
    blocked: [],
    avisoContexto: 150,
  }
}

// Erro de limite/cota do provedor. Erros de contexto (janela cheia) NÃO entram:
// esses são tratados pela compactação e trocar de modelo não resolve.
function isLimitError(err: { type?: string; message?: string; status?: number }): boolean {
  if (!err) return false
  if (err.status === 429) return true
  const text = `${err.type ?? ""} ${err.message ?? ""}`
  if (/context|token.{0,12}(length|window|limit)|too long|maximum.{0,10}context/i.test(text)) return false
  return /rate.?limit|quota|usage|credits?|exhaust|too many requests|limited|cap reached|429|resource_exhausted|overloaded/i.test(
    text,
  )
}

function minutes(ms: number): string {
  return `${Math.max(1, Math.round(ms / 60000))} min`
}

export default Plugin.define({
  id: "kdu9.fallback",
  async setup(ctx) {
    const mod = async (name: string) => {
      try {
        return await import(name)
      } catch {
        return null
      }
    }
    const fs: any = await mod("node:fs")
    const path: any = await mod("node:path")
    const cproc: any = await mod("node:child_process")

    const cfg = baseConfig()

    const log = (line: string) => {
      const full = `${new Date().toISOString()} ${line}`
      console.log(`[kdu9-fallback] ${line}`)
      if (!fs) return
      try {
        if (path) fs.mkdirSync(path.dirname(cfg.logFile), { recursive: true })
        fs.appendFileSync(cfg.logFile, full + "\n")
      } catch {
        /* log é opcional */
      }
    }

    let cfgStamp = -1

    // Lê o JSON e aplica em cfg (mantendo o mesmo objeto: os hooks já capturado
    // continuam válidos). Modelos em "blocked" nunca entram na cadeia.
    const loadConfig = () => {
      const fresh = baseConfig()
      try {
        if (fs && fs.existsSync(CONFIG_FILE)) {
          const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"))
          if (typeof raw.enabled === "boolean") fresh.enabled = raw.enabled
          if (Array.isArray(raw.blocked)) {
            fresh.blocked = raw.blocked.map(parseModel).filter((m: ChainEntry | null): m is ChainEntry => !!m)
          }
          if (Array.isArray(raw.chain)) {
            const chain = raw.chain.map(parseModel).filter((m: ChainEntry | null): m is ChainEntry => !!m)
            if (chain.length) fresh.chain = chain
          }
          const nums: Array<[string, string]> = [
            ["ttlMinutes", "ttlMinutes"],
            ["maxSwitches", "maxSwitches"],
            ["retryDelayMs", "retryDelayMs"],
            ["cooldownMinutes", "cooldownMinutes"],
            ["maxWaitMinutes", "maxWaitMinutes"],
          ]
          for (const [field, key] of nums) {
            const value = Number(raw[key])
            if (Number.isFinite(value) && value >= 0) (fresh as any)[field] = value
          }
          if (typeof raw.logFile === "string" && raw.logFile.trim()) fresh.logFile = raw.logFile.trim()
          if (typeof raw.aviso === "boolean") fresh.aviso = raw.aviso
          if (typeof raw.avisoScript === "string" && raw.avisoScript.trim()) fresh.avisoScript = raw.avisoScript.trim()
          if (Number.isFinite(Number(raw.avisoContexto))) fresh.avisoContexto = Math.max(0, Number(raw.avisoContexto))
        }
      } catch (error) {
        console.error(`[kdu9-fallback] config inválida em ${CONFIG_FILE}:`, error)
      }
      const forbidden = new Set(fresh.blocked.map(modelKey))
      const filtered = fresh.chain.filter((m) => !forbidden.has(modelKey(m)))
      fresh.chain = filtered.length ? filtered : baseConfig().chain.filter((m) => !forbidden.has(modelKey(m)))
      Object.assign(cfg, fresh)
      try {
        cfgStamp = fs ? fs.statSync(CONFIG_FILE).mtimeMs : -1
      } catch {
        cfgStamp = -1
      }
    }

    const ensureConfig = () => {
      if (!fs) return
      try {
        if (fs.statSync(CONFIG_FILE).mtimeMs !== cfgStamp) {
          loadConfig()
          log("config recarregada")
        }
      } catch {
        /* sem arquivo: mantém a atual */
      }
    }

    loadConfig()

    const sessions = new Map<string, SessionState>()
    // Último modelo visto por sessão — serve para o "next" manual saber de onde partir.
    const seen = new Map<string, ModelRef>()
    // Modelo -> instante (ms) em que volta a valer depois de estourar o limite.
    const cooldowns = new Map<string, number>()

    const alias = (m: ChainEntry) => modelKey(m)
    const isCooling = (key: string) => (cooldowns.get(key) ?? 0) > Date.now()

    const saveCooldowns = () => {
      if (!fs) return
      try {
        const data: Record<string, number> = {}
        const now = Date.now()
        for (const [key, until] of cooldowns) if (until > now) data[key] = until
        if (path) fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
        fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2))
      } catch {
        /* estado é opcional */
      }
    }

    try {
      if (fs && fs.existsSync(STATE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"))
        const now = Date.now()
        for (const [key, until] of Object.entries(raw ?? {})) {
          if (typeof until === "number" && until > now) cooldowns.set(key, until)
        }
      }
    } catch {
      /* estado corrompido: começa limpo */
    }

    const cool = (key: string, ms = cfg.cooldownMinutes * 60_000) => {
      cooldowns.set(key, Date.now() + ms)
      saveCooldowns()
    }

    // Próximo modelo livre, começando depois do atual e dando a volta na lista.
    const pickNext = (cur: { providerID: string; id: string } | null): ChainEntry | null => {
      const start = cur ? cfg.chain.findIndex((m) => m.providerID === cur.providerID && m.id === cur.id) + 1 : 0
      for (let step = 0; step < cfg.chain.length; step++) {
        const candidate = cfg.chain[(start + step + cfg.chain.length) % cfg.chain.length]
        if (!isCooling(alias(candidate))) return candidate
      }
      return null
    }

    // Quanto falta para o primeiro modelo sair do castigo.
    const waitForAny = (): { model: ChainEntry; ms: number } | null => {
      let best: { model: ChainEntry; ms: number } | null = null
      const now = Date.now()
      for (const m of cfg.chain) {
        const until = cooldowns.get(alias(m)) ?? 0
        if (until <= now) return { model: m, ms: 0 }
        if (!best || until < now + best.ms) best = { model: m, ms: until - now }
      }
      return best
    }

    const activate = async (sessionID: string, next: ChainEntry, from: string, switches: number) => {
      try {
        await ctx.session.switchModel({ sessionID, model: { providerID: next.providerID, id: next.id } })
      } catch (error) {
        // Não deixa estado apontando para um modelo que não existe: joga no
        // castigo longo e devolve o erro em vez de travar a sessão.
        cool(alias(next), 24 * 60 * 60_000)
        sessions.delete(sessionID)
        log(`sessão ${sessionID}: FALHA ao trocar para ${alias(next)}: ${String(error)}`)
        return false
      }
      sessions.set(sessionID, { providerID: next.providerID, id: next.id, at: Date.now(), switches, from })
      seen.set(sessionID, { providerID: next.providerID, id: next.id })
      log(`sessão ${sessionID}: trocado de ${from} para ${alias(next)}`)
      return true
    }

    // Aviso fixo na tela (janela sempre por cima) para troca ou esgotamento.
    const avisar = (
      de: string,
      para: string,
      motivo: string,
      modo: "troca" | "esgotado" | "contexto" = "troca",
      sessionID = "",
    ) => {
      log(`aviso na tela (${modo}): ${de} -> ${para} (${motivo})`)
      if (!cfg.aviso || !cproc) return
      try {
        const child = cproc.spawn(cfg.avisoScript, [de, para, motivo, modo, sessionID], {
          detached: true,
          stdio: "ignore",
          env: process.env,
        })
        child.unref()
      } catch (error) {
        log(`falha ao abrir o aviso: ${String(error)}`)
      }
    }

    log(
      `carregado (v${ctx.app.version}) — ${cfg.enabled ? "ativo" : "desligado"}, cadeia: ` +
        cfg.chain.map(alias).join(" -> ") +
        `, cooldown ${cfg.cooldownMinutes} min, espera máx ${cfg.maxWaitMinutes} min`,
    )

    // 1) Detecta o limite: castiga o modelo e troca para o próximo livre.
    await ctx.session.hook("retry", async (event) => {
      ensureConfig()
      if (!cfg.enabled) return
      const err = event.error ?? { type: "?", message: "" }
      if (!isLimitError(err)) {
        log(`retry: erro fora do escopo (${err.type}/${err.status ?? "-"}), mantido ${modelKey(event.model)}`)
        return
      }

      const atual = modelKey(event.model)
      cool(atual)
      const state = sessions.get(event.sessionID)
      const switches = (state?.switches ?? 0) + 1

      if (switches > cfg.maxSwitches) {
        log(`sessão ${event.sessionID}: ${cfg.maxSwitches} trocas sem sucesso — devolvendo o erro`)
        event.decision = { retry: false }
        return
      }

      const next = pickNext(event.model)
      if (!next) {
        const espera = waitForAny()
        const motivo = `limite em ${atual}`
        if (espera && espera.ms <= cfg.maxWaitMinutes * 60_000) {
          const delay = Math.min(espera.ms + 2000, 60_000)
          log(
            `sessão ${event.sessionID}: todos os modelos no limite; tentando de novo em ${minutes(delay)} ` +
              `(primeiro livre: ${alias(espera.model)})`,
          )
          event.decision = { retry: true, delay }
          return
        }
        const quando = espera ? `primeiro livre em ~${minutes(espera.ms)} (${alias(espera.model)})` : "sem previsão"
        log(`sessão ${event.sessionID}: todos os modelos no limite — ${quando}`)
        avisar(atual, "nenhum modelo livre", quando, "esgotado")
        event.decision = { retry: false }
        return
      }

      log(
        `sessão ${event.sessionID}: limite detectado (${err.type}/${err.status ?? "-"}: ${String(
          err.message ?? "",
        ).slice(0, 160)}) em ${atual}`,
      )
      const ok = await activate(event.sessionID, next, atual, switches)
      if (ok) avisar(atual, alias(next), `${err.type}${err.status ? ` ${err.status}` : ""}`)
      event.decision = { retry: true, delay: cfg.retryDelayMs }
    })
    log("hook retry registrado")

    // 2) Garante que a próxima requisição (inclusive a repetição) já saia no modelo novo.
    await ctx.session.hook("experimental.model.resolve", async (event) => {
      ensureConfig()
      if (event.kind === "primary") seen.set(event.sessionID, { providerID: event.model.providerID, id: event.model.id })
      if (!cfg.enabled || event.kind !== "primary") return
      const state = sessions.get(event.sessionID)
      if (!state) return

      if (Date.now() - state.at > cfg.ttlMinutes * 60_000) {
        sessions.delete(event.sessionID)
        log(`sessão ${event.sessionID}: fallback expirou (${cfg.ttlMinutes} min) — voltando ao modelo escolhido`)
        return
      }

      const chosen = modelKey(event.model)
      const fallback = modelKey(state)
      if (chosen !== fallback) {
        sessions.delete(event.sessionID)
        log(`sessão ${event.sessionID}: usuário escolheu ${chosen} — fallback liberado`)
        return
      }
      if (event.model.providerID !== state.providerID) return

      event.model = { providerID: state.providerID, id: state.id }
    })
    log("hook experimental.model.resolve registrado")

    // 3) Conversa grande: cada mensagem reenvia o histórico inteiro, então a
    // cota derrete. Avisa (janela por cima) a cada 50 mensagens acima do limite.
    const avisadoEm = new Map<string, number>()
    await ctx.session.hook("context", (event) => {
      anchor: {
        if (!cfg.enabled || !cfg.avisoContexto) break anchor
        const total = Array.isArray(event.messages) ? event.messages.length : 0
        if (total < cfg.avisoContexto) break anchor
        const ultimo = avisadoEm.get(event.sessionID) ?? 0
        if (total - ultimo < 50) break anchor
        avisadoEm.set(event.sessionID, total)
        log(`sessão ${event.sessionID}: ${total} mensagens — sugerindo compactar ou sessão nova`)
        avisar("sessão", `${total} mensagens`, "/compactar ou sessão nova para economizar", "contexto", event.sessionID)
      }
    })
    log("hook context registrado")

    // 3) Controle manual (teste e uso no dia a dia).
    const describe = () =>
      cfg.chain
        .map((m) => {
          const until = cooldowns.get(alias(m)) ?? 0
          const marca = until > Date.now() ? `  [no limite até ${new Date(until).toLocaleTimeString("pt-BR")}]` : ""
          return `- ${alias(m)}${marca}`
        })
        .join("\n")

    const run = async (action: string, sessionID: string | undefined, arg?: string): Promise<string> => {
      ensureConfig()
      const act = (action ?? "status").trim().toLowerCase()
      const state = sessionID ? sessions.get(sessionID) : undefined
      const atual = state ? modelKey(state) : sessionID && seen.get(sessionID) ? modelKey(seen.get(sessionID)!) : null

      if (act === "status") {
        const linha = state
          ? `fallback ativo: ${modelKey(state)} (veio de ${state.from}, ${state.switches} troca(s), desde ${new Date(
              state.at,
            ).toLocaleString("pt-BR")})`
          : "sem fallback ativo nesta sessão"
        return [
          `plugin: ${cfg.enabled ? "ativo" : "desligado"} | aviso na tela: ${cfg.aviso ? "sim" : "não"}`,
          `sessão: ${sessionID ?? "desconhecida"}`,
          linha,
          `cooldown: ${cfg.cooldownMinutes} min | espera máx: ${cfg.maxWaitMinutes} min`,
          "cadeia:",
          describe(),
        ].join("\n")
      }

      if (act === "next") {
        if (!sessionID) return "não consegui identificar a sessão"
        let cur: { providerID: string; id: string } | null = state ?? seen.get(sessionID) ?? null
        if (!cur) {
          try {
            const info: any = await ctx.session.get({ sessionID })
            const m = info?.model
            if (m?.providerID && m?.id) cur = { providerID: m.providerID, id: m.id }
          } catch {
            /* segue sem saber o atual */
          }
        }
        const next = pickNext(cur)
        if (!next) return "todos os modelos estão no limite agora — veja o status"
        const ok = await activate(sessionID, next, cur ? modelKey(cur) : "manual", (state?.switches ?? 0) + 1)
        return ok ? `agora usando ${alias(next)}` : `falhou ao trocar para ${alias(next)} — veja o log`
      }

      if (act === "reset") {
        if (!sessionID) return "não consegui identificar a sessão"
        const target = cfg.chain[0]
        sessions.delete(sessionID)
        cooldowns.clear()
        saveCooldowns()
        if (!target) return "cadeia vazia"
        try {
          await ctx.session.switchModel({ sessionID, model: { providerID: target.providerID, id: target.id } })
          log(`sessão ${sessionID}: reset manual para ${alias(target)} (cooldowns limpos)`)
          return `reset: voltou para ${alias(target)} e limpou os cooldowns`
        } catch (error) {
          return `falha no reset: ${String(error)}`
        }
      }

      if (act === "set") {
        if (!sessionID) return "não consegui identificar a sessão"
        const target = parseModel(arg ?? "")
        if (!target) return "uso: /kdu9-modelo set provedor/modelo"
        if (cfg.blocked.some((m) => modelKey(m) === modelKey(target))) return `${modelKey(target)} está na lista de bloqueados (nunca usar)`
        cfg.chain = [target, ...cfg.chain.filter((m) => modelKey(m) !== alias(target))]
        const ok = await activate(sessionID, target, state ? modelKey(state) : "manual", 0)
        return ok ? `cadeia agora começa em ${alias(target)}` : `falhou ao trocar para ${alias(target)}`
      }

      if (act === "simular") {
        if (!sessionID) return "não consegui identificar a sessão"
        if (!atual) return "não sei qual é o modelo atual desta sessão"
        cool(atual)
        const next = pickNext(atual)
        if (!next) {
          const espera = waitForAny()
          const quando = espera ? `primeiro livre em ~${minutes(espera.ms)} (${alias(espera.model)})` : "sem previsão"
          avisar(atual, "nenhum modelo livre", quando, "esgotado")
          return `simulado: ${atual} no castigo e nenhum modelo livre — ${quando}`
        }
        const ok = await activate(sessionID, next, atual, (state?.switches ?? 0) + 1)
        if (ok) avisar(atual, alias(next), "simulação de limite")
        return ok ? `simulado: ${atual} no castigo (${cfg.cooldownMinutes} min), agora ${alias(next)}` : "falhou"
      }

      if (act === "aviso") {
        const next = cfg.chain[1] ?? cfg.chain[0]
        avisar(atual ?? "modelo atual", next ? alias(next) : "modelo novo", "teste manual")
        return "aviso disparado — a janela fica por cima até você fechar"
      }

      if (act === "contexto") {
        avisar(
          "sessão",
          `${arg || cfg.avisoContexto} mensagens`,
          "/compactar ou sessão nova para economizar",
          "contexto",
          sessionID ?? "",
        )
        return "aviso de contexto disparado — a janela fica por cima até você fechar"
      }

      if (act === "compactar") {
        if (!sessionID) return "não consegui identificar a sessão"
        return await compactar(sessionID)
      }

      if (act === "diag") {
        const amostras: Array<[string, any]> = [
          ["limite 429", { status: 429, type: "provider.error", message: "Too Many Requests" }],
          ["quota", { type: "provider.error", message: "You have reached your usage limit for this period" }],
          ["rate limit", { type: "provider.error", message: "Rate limit exceeded, try again later" }],
          ["contexto cheio", { type: "provider.error", message: "maximum context length exceeded" }],
          ["token demais", { type: "provider.error", message: "prompt is too long: token limit" }],
          ["erro comum", { status: 500, type: "provider.error", message: "internal server error" }],
          ["entrada do usuário", { type: "informado", message: String(arg ?? "") }],
        ]
        return amostras.map(([nome, err]) => `${isLimitError(err) ? "TROCA" : "ignora"}  ${nome}`).join("\n")
      }

      return "ações: status | next | reset | set provedor/modelo | simular | aviso | contexto | compactar | diag"
    }

    const latestSession = async (): Promise<string | undefined> => {
      try {
        const page: any = await ctx.session.list({ directory: ctx.location.directory, limit: 5 })
        const list = page?.data ?? page?.items ?? page?.sessions ?? []
        return list?.[0]?.id
      } catch {
        return undefined
      }
    }

    try {
      await ctx.command.transform((editor) => {
        editor.add({
          name: "kdu9-modelo",
          description: "Fallback de modelo: status | next | reset | set | simular | aviso | contexto | diag",
          execute: async ({ sessionID, prompt }) => {
            const text = String(prompt?.text ?? "").trim()
            const [action, ...rest] = text.split(/\s+/)
            const out = await run(action || "status", sessionID, rest.join(" "))
            log(`comando /kdu9-modelo ${action || "status"} em ${sessionID}: ${out.replace(/\n/g, " | ")}`)
            await ctx.session.synthetic({ sessionID, text: `[kdu9-fallback]\n${out}` })
          },
        })
      })
    } catch (error) {
      log(`não consegui registrar o comando /kdu9-modelo: ${String(error)}`)
    }

    // Compactação manual de verdade (o comando /compact não existe no V2).
    const compactar = async (sessionID: string) => {
      try {
        await ctx.session.compact({ sessionID })
        log(`sessão ${sessionID}: compactação pedida`)
        return "compactação pedida — roda no próximo ponto seguro"
      } catch (error) {
        log(`sessão ${sessionID}: falha ao pedir compactação: ${String(error)}`)
        return `falha ao compactar: ${String(error)}`
      }
    }

    try {
      await ctx.command.transform((editor) => {
        editor.add({
          name: "compactar",
          description: "Resume a conversa para liberar espaço (compactação manual)",
          execute: async ({ sessionID }) => {
            const out = await compactar(sessionID)
            await ctx.session.synthetic({ sessionID, text: `[kdu9-fallback] ${out}` })
          },
        })
      })
    } catch (error) {
      log(`não consegui registrar o comando /compactar: ${String(error)}`)
    }

    try {
      await ctx.tool.transform((editor) => {
        editor.add({
          name: "kdu9_fallback",
          description:
            "Troca o modelo da sessão para o próximo da cadeia de fallback (ou mostra o status). Use quando o modelo atual estourar limite.",
          options: { codemode: true },
          input: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["status", "next", "reset", "set", "simular", "diag", "aviso", "contexto", "compactar"] },
              model: { type: "string", description: "provedor/modelo, usado com action=set" },
              session: { type: "string", description: "id da sessão (opcional)" },
            },
            additionalProperties: false,
          },
          execute: async (input: any, context: any) => {
            const action = String(input?.action ?? "status")
            let sessionID: string | undefined =
              input?.session || context?.sessionID || context?.session?.id || undefined
            if (!sessionID) sessionID = await latestSession()
            return { content: await run(action, sessionID, input?.model) }
          },
        })
      })
    } catch (error) {
      log(`não consegui registrar a ferramenta kdu9_fallback: ${String(error)}`)
    }

    return () => log("descarregado")
  },
})
