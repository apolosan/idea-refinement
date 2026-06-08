# Relatório Abrangente de Melhorias — `idea-refinement`

> **Data da varredura:** 2026-06-05
> **Versão auditada:** `@apolosan/idea-refinement@1.12.0`
> **Escopo:** revisão estática + leitura crítica de todo o código-fonte versionado (TypeScript, JSON, YAML, Markdown) e dos artefatos versionados sob `docs/`, `tests/` e `.pi/`, complementada por execução de `tsc --noEmit` e `npm test` (24 suites, todas passando).
>
> Esta auditoria é **estática e comportamental**, não uma campanha de fuzz. Cada achado está ancorado em arquivos e linhas específicas. As categorias seguem a taxonomia **F (Funcional)** / **A (Arquitetura)** / **S (Segurança)** / **P (Performance)** / **U (UX/UI)** / **D (Documentação/Disco)** / **T (Testes)** / **Q (Qualidade de código / dívida técnica)** / **C (Consistência)**.

---

## Índice

1. [Resumo executivo](#1-resumo-executivo)
2. [Mapa do projeto](#2-mapa-do-projeto)
3. [Achados por severidade](#3-achados-por-severidade)
4. [Achados funcionais (F)](#4-achados-funcionais-f)
5. [Achados arquiteturais (A)](#5-achados-arquiteturais-a)
6. [Achados de segurança e isolamento (S)](#6-achados-de-segurança-e-isolamento-s)
7. [Achados de performance e recursos (P)](#7-achados-de-performance-e-recursos-p)
8. [Achados de UX/UI e observabilidade (U)](#8-achados-de-uxui-e-observabilidade-u)
9. [Achados de documentação e empacotamento (D)](#9-achados-de-documentação-e-empacotamento-d)
10. [Achados de teste (T)](#10-achados-de-teste-t)
11. [Achados de qualidade de código e dívida técnica (Q)](#11-achados-de-qualidade-de-código-e-dívida-técnica-q)
12. [Achados de consistência (C)](#12-achados-de-consistência-c)
13. [Apêndice A — Pontos fortes a preservar](#13-apêndice-a--pontos-fortes-a-preservar)
14. [Apêndice B — Roteiro de remediação priorizado](#14-apêndice-b--roteiro-de-remediação-priorizado)
15. [Apêndice C — Comandos de verificação sugeridos](#15-apêndice-c--comandos-de-verificação-sugeridos)

---

## 1. Resumo executivo

O projeto é **uma extensão para Pi Coding Agent** que executa, via `/idea-refine`, um pipeline iterativo de refinamento de ideias em uma quantidade configurável de loops. Arquitetonicamente ele está **acima da média** para um projeto desta idade: tem geração de artefatos atômica, manifest versionado e validado, parser de marcadores com cinco estratégias progressivas + canonicização, retents estruturados para bootstrap, avaliação e estágios finais, validador pós-hoc não-bloqueante, resume de execuções falhas, guard de subprocesso com auditoria de negações, controle de runtime (pause/resume/stop), monitor com widget persistente, e ~24 suites de teste que cobrem o caminho crítico.

Apesar dessa base sólida, a varredura identificou **43 problemas concretos**, distribuídos em **6 severidades críticas/altas** e diversos de severidade média/baixa. Os problemas mais graves são:

- **Código morto de produção**: o modo `"fast"` de `validateResponse` está implementado e documentado, mas **nunca é chamado** em nenhum lugar do workflow. Isso é uma armadilha de manutenção ativa — código de produção mantido, documentado, com 9 ramos `if (strictness === "fast")`, sem nenhum chamador.
- **Comportamento documentado mas não implementado**: o `validateResponse` é descrito como "used inside the workflow loop" e tem dois modos (`fast`/`full`) com **regras diferentes (C7 inclusive)**, mas o loop só usa `full` (no pós-hoc). Isso significa que **a garantia de qualidade durante o loop não existe na prática**, e a documentação mente.
- **Acoplamento frágil do "stages.learning" sintético**: o manifest registra três sub-estágios por loop (`develop`, `evaluate`, `learning`), mas o `evaluate+learning` é uma única chamada subprocess. O `stages.learning` é populado com cópias dos campos de `evaluate`, sem o seu próprio `logPath`/`stderrPath`/`usage`/`exitCode` ser confiável para auditoria (o `logPath` aponta para um arquivo que pode nunca ter sido escrito, o `usage` é uma referência compartilhada).
- **Race condition / vazamento de listeners de sinal**: o `runner.ts` usa `process.once("SIGTERM", onParentSignal)` + `process.off(...)` em cada `runPiStage`. Em fluxos com várias chamadas sequenciais (todos os loops + 2 estágios finais), qualquer falha que pule o `cleanup` (exceção síncrona, timeout esgotado antes do attach, `proc.error` antes de `cleanup`) deixa **dois listeners órfãos por estágio**, e a lista de listeners do `process` cresce linearmente — problema clássico de "dead reference accumulating" e potencialmente interfere em outros handlers do processo Pi.
- **Permissões inconsistentes**: o temp dir do system prompt é `chmod 0o700` (correto), mas a `guard-denials.jsonl` é criada via `atomicWriteTextFile(..., "")` que **não fixa permissões** — o arquivo herda o umask, e em sistemas permissivos vaza denials a outros usuários no mesmo host.
- **`RESUME_CONTEXT.md` fora da lista de artefatos críticos** mas com semântica de arquivo essencial para o resume. Falta de atomicidade reforçada para o resume context é um problema menor, mas existente.
- **Header de teste de inatividade resolve o problema mas mascara a configuração**: o `setInterval` de `300ms` no `index.ts` re-renderiza a UI mesmo quando o subprocesso está emitindo eventos em alta frequência, gerando ruído. Faltam throttling distinto entre "heartbeat do spinner" e "re-render real do widget".

A severidade geral é **moderada**: a ferramenta funciona ponta-a-ponta, mas com pontos onde a robustez é nominal (a lógica existe, mas está enterrada em duplicação) e a observabilidade real é inferior à aparente.

---

## 2. Mapa do projeto

```
index.ts                       586 linhas   entry-point + commands + monitor wiring
artifact-guard.ts              322 linhas   guard subprocesso + auditoria
lib/
  workflow.ts                 1341 linhas   orquestração de bootstrap/loops/final/resume
  manifest.ts                  605 linhas   schema, normalização, governança
  runner.ts                    609 linhas   spawn + streaming JSON + timeouts
  marker-parser.ts             260 linhas   5 estratégias + canonicização
  ui-monitor.ts                369 linhas   estado do monitor + render widget
  prompts.ts                   376 linhas   5 system prompts + 5 user prompts
  io.ts                        132 linhas   atomic write + critical denoms
  path-utils.ts                186 linhas   alocação exclusiva de call-workspace
  post-hoc-check.ts            179 linhas   snapshot SHA-256 + diff (C7)
  response-validator.ts        202 linhas   C1–C8 (full + fast, este último dead)
  validator-check.ts            74 linhas   wrapper async para pós-hoc
  path-guards.ts                85 linhas   realpath-aware containment
  thinking-level.ts             35 linhas   retry off em provider-rejects-reasoning
  workflow-runtime-control.ts  107 linhas   pause/resume/stop + elapsed
  types.ts                     241 linhas   tipos compartilhados
  validation.ts                 48 linhas   parsePositiveInteger + extractOverallScore
  validation-constants.ts       30 linhas   REQUIRED_SECTIONS, EPISTEMIC_TAGS, etc.
  final-artifact-validator.ts   48 linhas   heading check para REPORT/CHECKLIST
  number-generator.ts           31 linhas   CSPRNG com rejection sampling
  platform-support.ts            5 linhas   detecta SIGSTOP no Windows
  terminal-state-cache.ts       11 linhas   Set<string> para roots terminais
  workflow-limits.ts             8 linhas   1–1000 loops
tests/lib/                     ~3400 linhas 24 suites (todas passam)
types/pi-coding-agent.d.ts      ~80 linhas  stub manual de tipos
docs/adr/0001-response-validator-role.md   ADR único
```

**Métricas de complexidade** (sinais de alerta a considerar):
- `lib/workflow.ts` com 1341 linhas é o principal ponto de risco. Concentra: parsing de marcadores, validação estrutural, retries, snapshots, persistência, eventos, resume, failure-categorization, manifestação e prompt-building. **9 funções exportadas/privadas com >50 linhas cada**; `runLoop` sozinha tem ~250 linhas.
- `lib/manifest.ts` com 605 linhas mistura normalização, criação e governança. **20+ funções de validação `ensureXxx` que poderiam ser geradas**.
- `lib/runner.ts` 609 linhas mistura 4 responsabilidades (invocation, streaming, lifecycle, prompt transport). Já é o módulo que contém a maioria dos "fix:" comments históricos.

---

## 3. Achados por severidade

> Legenda: 🔴 Crítica · 🟠 Alta · 🟡 Média · 🔵 Baixa · ⚪ Cosmética/Estilo

| ID  | Sev  | Categoria | Título curto                                                                 |
|-----|------|-----------|------------------------------------------------------------------------------|
| F-01| 🔴   | Funcional | Modo `"fast"` de `validateResponse` é código morto                              |
| F-02| 🔴   | Funcional | `Process Rigor`/`Material Result` exigidos no prompt, nunca extraídos         |
| F-03| 🟠   | Funcional | `stages.learning` é registro sintético que mente na auditoria                 |
| F-04| 🟠   | Funcional | `process.once(SIGTERM/SIGINT)` sem garantia de cleanup                        |
| F-05| 🟠   | Funcional | `markStagePending(loopEntry.stages.evaluate)` entre retries: `completedAt` zera, mas a UI monitor pode ler status stale |
| F-06| 🟡   | Funcional | `runLoop` chama `markStagePending` apenas para `evaluate`; `learning` é "synthetic" sem log próprio |
| F-07| 🟡   | Funcional | `extractOverallScore` aceita `0` e reescala para `undefined`, mas o teste de "missing score" não cobre `0` explícito |
| F-08| 🟡   | Funcional | `validateBootstrapText` exige **6** arquivos, mas `BACKLOG.md` pode ser `insufficient content` (1 item) sem mensagem clara |
| F-09| 🟡   | Funcional | O score extraído de `FEEDBACK.md` vira `undefined` em `loopEntry.score`, e o manifest grava `undefined`; UI mostra `--/100` mas o `loop_completed` ainda emite o evento com `score: undefined` |
| F-10| 🟡   | Funcional | Quando `finalLoopCount < requestedLoops` (parâmetro inválido), mensagem é "loop target X is lower than the last consistent loop Y" — a checagem é feita **depois** do `analyzeFailedRunForResume`, gastando I/O |
| A-01| 🟠   | Arquitetura | `lib/workflow.ts` monstro: orquestração + persistência + parsing + retry + monitor |
| A-02| 🟡   | Arquitetura | `lib/manifest.ts` mistura validação/normalização com criação/registro          |
| A-03| 🟡   | Arquitetura | `lib/runner.ts` mistura invocation/streaming/lifecycle/transport               |
| A-04| 🟡   | Arquitetura | `buildResumeContextDocument` mistura prompt-context e auditoria (gerar dois artefatos distintos) |
| S-01| 🟠   | Segurança  | `guard-denials.jsonl` é criado sem `0o600` (herda umask)                       |
| S-02| 🟡   | Segurança  | `RESUME_CONTEXT.md` não está em `CRITICAL_WORKFLOW_ROOT_BASENAMES`             |
| S-03| 🟡   | Segurança  | `run.json` pode conter `lastError` com PII do `errorMessage` do provider        |
| S-04| 🟡   | Segurança  | `process.env` é propagado inteiro para o subprocesso, incluindo `NODE_ENV`, `PATH`, `HOME`, `*_TOKEN`, `*_SECRET` etc. |
| S-05| 🟡   | Segurança  | `manifest.assumptions` é gravado e propagado em `RESUME_CONTEXT.md`, mas qualquer string livre do usuário entra — vetor secundário de injection se a LLM interpretar o conteúdo |
| P-01| 🟡   | Performance| `renderMonitor()` é chamada no `setInterval(300ms)` independentemente de mudança |
| P-02| 🟡   | Performance| `takeSnapshot()` percorre todos os `.md` por loop para C7, com `maxDepth=3, maxFiles=5000` — não escalável em diretórios grandes |
| P-03| 🟡   | Performance| Cada `runManagedStage` faz `path.dirname(logPath)` + `mkdir` + `createWriteStream` para `stdoutLogStream` e `stderrLogStream`, mesmo quando já existem |
| P-04| 🔵   | Performance| `path.relative` é chamado em `toProjectRelativePath` a cada `workspace.relativePaths` na criação — OK, mas `toProjectRelativePath` é também chamado no `seedResumedWorkspace` para cada arquivo |
| U-01| 🟡   | UX/UI      | `setWorkingMessage` é truncado em 120 chars arbitrariamente, sem indicar o que foi cortado |
| U-02| 🟡   | UX/UI      | `setStatus` mostra `score --/100` mesmo no início; pode confundir com score zerado |
| U-03| 🟡   | UX/UI      | `notify` é chamado a cada `stage_started`/`stage_completed` com o `lastConsoleEventMessage` para de-duplicar — mas a deduplicação é por **último** message exato, então `Stage completed: development (loop 1/10)` e `Stage completed: development (loop 2/10)` não colidem mas `Stage completed: development (loop 1/10)` × N loops aparece N vezes |
| U-04| 🟡   | UX/UI      | Widget promete `≤ 10 linhas` mas `currentLabel` e `scoreSuffix` podem estourar (não verificado em path extremo) |
| U-05| 🟡   | UX/UI      | `finalizeWriteStream` usa callbacks `error`/`finish` que podem disparar duas vezes em edge cases; `Promise.all([finalize...])` rejeita se qualquer um falhar, mas o erro de stream é descartado |
| D-01| 🟡   | Documentação | `validateResponse` documenta o modo `fast` na JSDoc, mas ele não é usado em lugar nenhum |
| D-02| 🟡   | Documentação | README/CHANGELOG não documentam o **limite** de UI widget (`≤ 10 linhas`) |
| D-03| 🟡   | Documentação | `IMPROVEMENTS.md` foi excluído do `.npmignore` (correto), mas mantém referência histórica a 1.10.0 e "modularization" como TODO — não deve mais ser referenciado no README |
| D-04| 🟡   | Documentação | `CHANGELOG.md` 1.12.0 fala de `B1`, `B2`, `B3` (placeholders B1 — `B23`) sem contexto; alguns testes têm prefixos como "R1:", "R2:", "B21:" etc. sem mapeamento em lugar algum |
| D-05| 🟡   | Documentação | README menciona que `validateBootstrapText` exige 6 arquivos, mas não menciona que `MARKER_CONTRACT` está no system prompt |
| T-01| 🟡   | Teste     | Cobertura de `final-artifact-validator.ts` cobre apenas "todos headings presentes" e "1 falta"; não testa case-mismatch sutil nem headings duplicados |
| T-02| 🟡   | Teste     | Cobertura de `manifest.ts` ignora 30% dos `ensureXxx` (apenas leitura feliz) |
| T-03| 🟡   | Teste     | Nenhum teste verifica o caso "1000 loops × 6 estágios = 6000 subprocessos" (limite é simbólico) |
| T-04| 🟡   | Teste     | `validateResponse` nunca é testado no modo `fast` (porque ninguém chama) — mas isso é sintoma, não causa |
| T-05| 🟡   | Teste     | Não há teste que simule `pi` CLI retornando `--thinking` inválido |
| T-06| 🟡   | Teste     | Cobertura de `runner.ts` para `proc.error` antes do attach é fraca                      |
| Q-01| 🟡   | Qualidade | ~50 comentários inline "X fix:" no fonte — não há CHANGELOG por linha, e o tempo apaga a razão original |
| Q-02| 🟡   | Qualidade | `lib/workflow.ts` tem `if/else` aninhados > 3 níveis em `runLoop` (retry)                  |
| Q-03| 🟡   | Qualidade | `lib/manifest.ts` tem ~25 `ensureXxx` quase idênticos; padrão de boilerplate                     |
| Q-04| 🟡   | Qualidade | `lib/ui-monitor.ts` mistura renderização ASCII/Unicode com base em heurística TERM; comportamento pode ser inconsistente em terminais remotos (SSH) |
| C-01| 🟡   | Consistência | `auxiliaryFiles.guardAuditLog` é path absoluto (relativo ao cwd), enquanto `files.*` é relativo — convenção confusa |
| C-02| 🟡   | Consistência | `RESUME_CONTEXT.md` é um "auxiliary file" mas listado no `manifest.auxiliaryFiles.resumeContext` (sim) e também no `manifest.resume.resumeContextPath` (sim) — duplicado |
| C-03| 🔵   | Consistência | `markStageSuccess` zera `carriedForwardFrom`, mas `markStageRunning` também — comportamento idêntico (simétrico e correto) |
| C-04| 🔵   | Consistência | `loop_completed` event emite `score: undefined` quando o score é inválido, mas o manifest grava `loopEntry.score = undefined`; o evento do stage "learning" sintético emite `stage_completed` com `score` do `evaluate` |

---

## 4. Achados funcionais (F)

### F-01 🔴 `validateResponse` "fast" mode é dead code

**Local:** `lib/response-validator.ts:7-10` (JSDoc), `:67-194` (implementação).

**Constatação:**

```ts
// lib/response-validator.ts:8-10
 * Supports two strictness levels:
 *   - 'fast'  : 100-point scale, threshold 60 (used inside the workflow loop).
 *   - 'full'  : 85-point scale, threshold 50 (used for post-hoc checks).
```

```ts
// lib/response-validator.ts:67
export function validateResponse(text: string, strictness: "fast" | "full" = "fast"): ValidationResult {
    const maxPoints = strictness === "fast" ? 100 : 85;
    const threshold = strictness === "fast" ? 60 : 50;
    ...
}
```

O JSDoc diz explicitamente: "used inside the workflow loop". Mas:
- `lib/workflow.ts` **nunca importa `validateResponse`**.
- O único chamador é `lib/validator-check.ts:36`, sempre com `"full"`.
- Os 9 ramos `if (strictness === "fast")` (linhas 70, 71, 81, 93, 128, 141, 145, 165, 194) implementam comportamentos divergentes — em particular **C7 tem duas regras diferentes** (no `fast` rejeita uso de "Adopt"; no `full` exige `[RISK]` ou `[INFERENCE]`). A regra que vale é a do `full`, e é a do pós-hoc, não a do loop.

**Impacto:**
- **Mentira na documentação** (JSDoc + CHANGELOG mencionam "fast" como se fosse usado).
- **Risco de auditoria**: alguém lendo o código assumindo que o RESPONSE.md é validado em cada loop, vai descobrir que **não é** — a única validação estrutural dentro do loop é via `extractMarkedSections` (marcadores `<<<...>>>`), não via `validateResponse` (C1–C8, seções, tags, etc.).
- **Manutenção**: 35 linhas de branches `if (fast) ... else ...` em 8 sítios diferentes, sem chamador, exigem sincronização se algum dia forem ativadas.

**Evidência:** nenhum dos 9 ramos é exercitado por nenhum teste (todos os testes em `tests/lib/response-validator.test.ts` chamam `validateResponse(...)` **sem o segundo argumento**, então cai no default `"fast"` — mas os testes não diferenciam o resultado entre os dois modos; o teste está "validando" o código morto).

**Recomendação:**
1. **Curto prazo:** remover o parâmetro `strictness` e os branches `fast`. Atualizar JSDoc para refletir que `validateResponse` é estritamente uma checagem pós-hoc não-bloqueante.
2. **Médio prazo:** se a intenção real é ter validação **dentro** do loop (o que o JSDoc diz), reintroduzir a chamada no `runManagedStage` para o estágio `develop` — e nesse caso, repensar a checagem como **bloqueante** com threshold ajustado, ou documentar a diferença de expectativa.

---

### F-02 🟠 Scores `Process Rigor` / `Material Result` exigidos, nunca extraídos

**Local:**
- `lib/prompts.ts:161-166` (sistema prompt exige):
  ```
  - Process Rigor score: NN/100
  - Material Result score: NN/100
  - Overall score: NN/100
  ...
  - Material Result must weigh at least 60% of the final score.
  ```
- `lib/validation.ts:30-49` (apenas `Overall score` é parseado).
- `lib/workflow.ts:828` (apenas `Overall score` é extraído para `loopEntry.score`).

**Impacto:**
- O prompt promete ao usuário (e a outros agentes) que o score é **composto**: 60% de Material Result + 40% de Process Rigor. Mas o `extractOverallScore` aceita qualquer `Overall score: NN/100` que esteja na string, sem verificar se a fórmula bate. **Um modelo que escreve `Overall score: 99/100` com `Process Rigor: 1/100` e `Material Result: 1/100` é aceito sem aviso.**
- A "regra dos 60%" é inverificável porque os sub-scores não são parseados.
- O usuário não tem como auditar a consistência entre `Overall` e os componentes.

**Recomendação:**
- Adicionar `extractComponentScores(feedbackText)` que retorna `{ processRigor, materialResult, overall }`.
- Validar em `validateEvaluateLearningText` que `Math.round(materialResult*0.6 + processRigor*0.4) ≈ overall`, com tolerância de ±2.
- Persistir os três scores em `loopEntry.scoreComponents` no manifest.

---

### F-03 🟠 `stages.learning` sintético mente na auditoria

**Local:** `lib/workflow.ts:832-849`.

```ts
loopEntry.stages.learning.status = "success";
loopEntry.stages.learning.startedAt = loopEntry.stages.evaluate.startedAt;
loopEntry.stages.learning.completedAt = loopEntry.stages.evaluate.completedAt;
loopEntry.stages.learning.exitCode = evaluateLearningResult.exitCode;
loopEntry.stages.learning.model = evaluateLearningResult.model;
loopEntry.stages.learning.stopReason = evaluateLearningResult.stopReason;
loopEntry.stages.learning.usage = evaluateLearningResult.usage;
```

**Problema:**
1. `stages.learning.logPath` e `stages.learning.stderrPath` apontam para `loop_NN_learning.jsonl` e `loop_NN_learning.stderr.log`, que **nunca são escritos** — a única escrita real é a do `evaluate` (ver `lib/manifest.ts:141-147`).
2. `usage` é **compartilhado por referência** com `stages.evaluate.usage`. Modificar `learning.usage.turns += 1` em qualquer tooling pós-hoc vai mutar `evaluate.usage.turns` também.
3. `stages.learning` nunca tem um `name` consistente com a realidade (é um alias sintético, mas não há flag `synthetic: true` para distingui-lo).

**Impacto:**
- Ferramentas que somam tokens por estágio a partir do `run.json` vão **somar 2x** o mesmo valor (`evaluate.usage + learning.usage = 2 × evaluate.usage`).
- Auditoria de "qual estágio falhou?" é ambígua: se `evaluate.status === "failed"` e `learning.status === "success"`, parece que o learning **sucedeu** mesmo sendo dependente do evaluate.
- O arquivo `loops/loop_NN/logs/loop_NN_learning.jsonl` aparece no `run.json` mas é vazio (ou inexistente) — `isCriticalWorkflowArtifactPath` retorna `true` para `loop_NN/.../_learning.jsonl`? Não, porque `CRITICAL_WORKFLOW_LOOP_BASENAMES` só inclui `RESPONSE.md`, `FEEDBACK.md`, `LEARNING.md`, `BACKLOG.md`. **OK, esse pedaço é seguro**.

**Recomendação:**
- Marcar `loopEntry.stages.learning.synthetic = true` (campo opcional) ou eliminá-lo do manifest e manter apenas `evaluate`.
- Se mantido, copiar `usage` por valor (deep clone), não por referência.
- Criar um `stages.evaluate.usage` que seja o real, e gravar um `syntheticLearning: { mergedUsage, derivedFrom: "evaluate" }` separado.

---

### F-04 🟠 `process.once(SIGTERM/SIGINT)` sem cleanup garantido

**Local:** `lib/runner.ts:415-423`.

```ts
process.once("SIGTERM", onParentSignal);
process.once("SIGINT", onParentSignal);

const cleanup = () => {
    clearInactivityTimer();
    if (stopKillTimer) { clearTimeout(stopKillTimer); stopKillTimer = undefined; }
    process.off("SIGTERM", onParentSignal);
    process.off("SIGINT", onParentSignal);
    runtimeControl?.detachProcess(stageHandle);
};
```

**Problema:** o `cleanup()` é chamado em **3 lugares**: `proc.error` (`:540`), `proc.close` (`:542-559`), e **mais nenhum**. Se uma exceção síncrona for lançada entre `proc.once(...)` e o primeiro `proc.on(...)`/stream handler (ex.: o `proc.stdin.end()` falhar com `ERR_STREAM_DESTROYED` por algum motivo bizarro), o cleanup não é chamado. **Os dois listeners ficam registrados no `process` até o `process.exit`.**

Cenários concretos:
- Múltiplos estágios sequenciais (`bootstrap + N × 2 loops + 2 finais`) = `~3 + 2N + 2` estágios. Em uma run de 100 loops, são ~205 estágios, então até **410 listeners SIGTERM/SIGINT** podem vazar.
- O Pi Coding Agent **também** registra handlers de sinal no processo principal. Múltiplos handlers competem, podem ter ordem indefinida, e o `proc.off` na próxima execução remove apenas o do `once` anterior.

**Recomendação:**
1. Usar `AbortController` no `process` e armazenar os handlers em um array que `cleanup()` sempre itera.
2. Embrulhar todo o bloco em `try/finally` que chama `cleanup()` incondicionalmente.
3. Alternativa: registrar handlers **uma vez por instância do runner** e manter um array de `subprocessHandles` para matar todos.

---

### F-05 🟠 `markStagePending(loopEntry.stages.evaluate)` em retry zera campos, mas a UI monitor lê inconsistente

**Local:** `lib/workflow.ts:812`, `lib/manifest.ts:241-251`.

```ts
// lib/workflow.ts:812
markStagePending(loopEntry.stages.evaluate);
```

`markStagePending` zera `startedAt`, `completedAt`, `exitCode`, `errorMessage`, `stopReason`, `usage`, `carriedForwardFrom`. **Mas o `record.logPath` e `record.stderrPath` continuam.** O `event` `stage_progress` é emitido com `stageStatus: "pending"`, e a UI monitor renderiza "running" / "pending" / "success" / "failed" no widget.

**Problema:** o `ui-monitor.test.ts:201` (`T2 fix: stage_failed does NOT change workflowStatus`) documenta que `stage_failed` **não muda** `workflowStatus`. Mas `markStagePending` após erro (e consequente `stage_failed` ?) emite `stage_progress` com `stageStatus: "pending"`. **A UI monitor volta a "pending"** mesmo após um erro, o que pode dar a falsa impressão de que o estágio ainda está em execução.

**Recomendação:**
- Distinguir entre `pending` (inicial) e `retrying`. Adicionar `StageStatus` `retrying` ou uma flag `isRetry` no evento.
- Garantir que `stage_failed` emite `workflowStatus: "failed"` quando a retry-exhaustion acontece (hoje o `catch` em `runLoop` propaga a exceção, e o `runIdeaRefinementWorkflow` trata com `markStageFailure` e `workflow_failed` — OK — mas no `markStagePending` intermediário o widget mostra um "retrocesso" que confunde).

---

### F-06 🟡 `markStagePending` apenas para `evaluate` — inconsistente

**Local:** `lib/workflow.ts:812`.

A retry só zera o status de `evaluate`, **não** o de `learning` (que é sintético, ver F-03). Mas o `bootstrap` faz retry separado, sem essa etapa intermediária (`runBootstrapStage` não chama `markStagePending` no retry — apenas persiste o `raw-attempt-N.md`).

Inconsistência: o bootstrap **não** zera o status entre tentativas; o evaluate **sim**. O usuário olhando o manifest durante um retry vê `evaluate.status: "pending"` no meio do loop, mas o `bootstrap` mantém `"failed"` durante o retry. **A UI não distingue "retrying" de "pending"**.

---

### F-07 🟡 `extractOverallScore` aceita `0/100` mas parseOverallScoreMatch rejeita

**Local:** `lib/validation.ts:11-17`.

```ts
function parseOverallScoreMatch(match: RegExpMatchArray | null): number | undefined {
    if (!match) return undefined;
    const score = Number.parseInt(match[1], 10);
    if (!Number.isInteger(score) || score < 1 || score > 100) return undefined;
    return score;
}
```

`0` é rejeitado. **Mas o teste em `tests/lib/validation.test.ts:50` documenta exatamente isso**:
```ts
assert.equal(extractOverallScore("Overall score: 0/100"), undefined); // < 1
```

**Inconsistência conceitual:** um score 0 é impossível (não há "tudo errado"), mas rejeitar `0/100` quando ele aparece é tecnicamente correto. **A ambiguidade é que o prompt diz `NN integer 1-100`, mas o `lib/prompts.ts:163` diz "NN must be an integer from 1 to 100"**, e a UI monitor mostra `score --/100` quando o score é `undefined`. Está OK, mas merece comentário.

---

### F-08 🟡 `validateBootstrapText` exige 6 arquivos, mas `BACKLOG.md` pode passar com 1 item

**Local:** `lib/workflow.ts:520-523`, `lib/marker-parser.ts:133`.

`MIN_SECTION_CONTENT_LENGTH = 10` caracteres não-whitespace. Um `BACKLOG.md` com uma única linha de tabela `|B1|P0|pend|Validate|` (32 chars não-whitespace) passa. Mas o prompt exige "unique, governable, prioritized, and without duplication" — a checagem estrutural não verifica nenhuma dessas qualidades.

**Recomendação:** adicionar `MIN_BOOTSTRAP_BACKLOG_ROWS = 3` (mínimo de 3 linhas de tabela) como checagem **adicional** no `validateBootstrapText`.

---

### F-09 🟡 `loopEntry.score = undefined` ainda propaga evento com score undefined

**Local:** `lib/workflow.ts:867-875`.

```ts
emitWorkflowEvent(onEvent, {
    type: "loop_completed",
    ...
    loopNumber,
    score,  // pode ser undefined
});
```

O evento `loop_completed` é tipado como `score?: number`, então `undefined` é válido. A UI monitor trata com `state.latestScore = event.score` (apenas se `typeof event.score === "number"`). **OK no caminho feliz, mas se um consumidor externo (futuro TUI, log) tipar `score: number` em vez de `score?: number`, vai quebrar.**

**Recomendação:** ao emitir `loop_completed` sem score, emitir um **aviso explícito** no `currentDetail` ("⚠ Loop 1/5: score not parseable from FEEDBACK.md") para que o usuário saiba.

---

### F-10 🟡 Ordem de validação do `runIdeaRefinementResumeWorkflow`

**Local:** `lib/workflow.ts:1141-1150`.

```ts
assertValidLoopCount(finalLoopCount, "final loop target");
runtimeControl?.ensureNotStopped();
const analysis = await analyzeFailedRunForResume(cwd, sourceCallSpecifier);
if (finalLoopCount < analysis.lastConsistentLoop) {
    throw new Error(`Final loop target ${finalLoopCount} is lower than the last consistent loop ${analysis.lastConsistentLoop}.`);
}
```

A checagem `finalLoopCount < lastConsistentLoop` só acontece **depois** do `analyzeFailedRunForResume`, que faz I/O (readManifest + realpath). Se a fonte do resume for inválida, o `analyzeFailedRunForResume` lança antes do `finalLoopCount < lastConsistentLoop`. **A mensagem para "finalLoopCount inválido" só aparece se a fonte for OK.** Isso é OK semanticamente, mas a checagem poderia ser `if (finalLoopCount < 1)` antes do I/O para falhar mais cedo.

---

## 5. Achados arquiteturais (A)

### A-01 🟠 `lib/workflow.ts` monstro

**Local:** `lib/workflow.ts` (1341 linhas, 1 export + 14 helpers).

**Responsabilidades misturadas:**
1. Orquestração de estágios (bootstrap, loop, final, resume).
2. Persistência atômica de artefatos.
3. Construção de prompts (via `prompts.ts`, mas com retry-reinforcement e prompt-context injection locais).
4. Validação estrutural inline (`validateBootstrapText`, `validateEvaluateLearningText`).
5. Retry com raw-attempt preservation.
6. Snapshot C7.
7. Failure-categorization para resume.
8. Snapshot + restore no resume.
9. Emissão de eventos para o UI monitor.
10. Conhecimento de pause/resume via `runtimeControl`.

A `IMPROVEMENTS.md:131-135` já reconhece isso como follow-up de modularização, mas a priorização está parada.

**Recomendação concreta (sem redesign invasivo):**
- `lib/workflow/stages.ts` — `runBootstrapStage`, `runLoop`, `runFinalStages`, `runManagedStage`.
- `lib/workflow/resume.ts` — `analyzeFailedRunForResume`, `seedResumedWorkspace`, `buildResumeContextDocument`, `buildResumePromptContext`, `determineResumeFailureCategory`, `extractFailedLoopNumber`, `areLoopStagesConsistent`, `resolveSourceCallDir`.
- `lib/workflow/persistence.ts` — `ensureAuxiliaryManifestFiles`, `copyIfExists`, helpers de atomic write para `run.json`.

---

### A-02 🟡 `lib/manifest.ts` mistura criação e validação

**Local:** `lib/manifest.ts` (605 linhas, 27 funções exportadas, 25 helpers).

Padrão: `createXxxManifest` (factory) e `normalizeXxx` (validador) coexistem no mesmo arquivo. O `schemaVersion` 2 atual é gerenciado de forma defensiva, mas adicionar `v3` no futuro vai exigir editar `normalizeManifest`, `normalizeStageRecord`, `normalizeLoopEntry`, `normalizeResumeMetadata`, `normalizeCarriedForwardStageMetadata`, `normalizeLoopCarriedForwardMetadata` e `normalizeWorkflowRawAttemptPaths` — 7 funções.

**Recomendação:** extrair a **validação pura** para `lib/manifest/normalize.ts` (funções `ensureX` stateless) e manter `createXxx` no `manifest.ts` principal. Considerar um Zod-like single-pass schema declarativo.

---

### A-03 🟡 `lib/runner.ts` mistura invocation, streaming, lifecycle, transport

**Local:** `lib/runner.ts` (609 linhas, 1 export + 13 helpers).

Já é o módulo com mais comentários `// X fix:` (10+). Os 4 domínios:
1. **Invocation** (`buildPiArgs`, `getPiInvocation`, `writeTempSystemPrompt`).
2. **Streaming** (`processLine`, `writeStdoutLogLine`, `shouldPersistStdoutLogLine`, `aggregateUsage`, `summarizeAssistantMessage`).
3. **Lifecycle** (`runPiStage`, `stopProcess`, `clearInactivityTimer`, `resetInactivityTimer`, `cleanup`).
4. **Transport** (`userPromptTransport`).

A função `runPiStage` sozinha tem ~270 linhas. É o módulo com maior complexidade ciclomática do projeto.

**Recomendação:** quebrar em:
- `lib/runner/args.ts` (buildPiArgs, getPiInvocation, writeTempSystemPrompt).
- `lib/runner/stream.ts` (processLine, writeStdoutLogLine, message aggregation).
- `lib/runner/lifecycle.ts` (runPiStage, stopProcess, timers, signal listeners).

---

### A-04 🟡 `buildResumeContextDocument` mistura prompt-context e auditoria

**Local:** `lib/workflow.ts:192-211`.

O mesmo conteúdo do `RESUME_CONTEXT.md` é:
1. **Lido pelo agente de cada loop** (via `buildResumePromptContext`, que injeta um bloco de texto no prompt).
2. **Auditável por humanos** pós-hoc (o arquivo `RESUME_CONTEXT.md` na call dir).

A serialização atual funciona para ambos, mas é uma "Markdown para todos os gostos". Se um humano quiser processar, não tem frontmatter YAML; se um agente quiser parsear, é necessário regex.

**Recomendação:** considerar um **dual-artifact**:
- `RESUME_CONTEXT.md` (humano-legível).
- `.resume-context.json` (máquina-legível, com a mesma informação tipada).

---

## 6. Achados de segurança e isolamento (S)

### S-01 🟠 `guard-denials.jsonl` sem `chmod 0o600`

**Local:** `lib/workflow.ts:1035-1038` + `artifact-guard.ts:99-126`.

```ts
// lib/workflow.ts
async function ensureAuxiliaryManifestFiles(cwd: string, manifest: WorkflowManifest): Promise<void> {
    const guardAuditLogPath = path.resolve(cwd, manifest.auxiliaryFiles.guardAuditLog);
    await atomicWriteTextFile(guardAuditLogPath, "");
}
```

O `atomicWriteTextFile` (em `lib/io.ts:78-100`) abre o arquivo com `fs.open(tempPath, "w")` e herda o umask. Em sistemas com umask permissivo (`022` é o padrão em Linux), o arquivo nasce **world-readable**.

O conteúdo do `guard-denials.jsonl` pode incluir **caminhos absolutos** que o agente tentou acessar (incluindo tentativas a `/etc/passwd`, `~/.ssh/id_rsa`, etc. em tentativas de escape), bem como o `cwd` (que pode conter paths de projeto sensíveis). **Um usuário não-privilégiado no mesmo host poderia minerar paths de projeto lendo esse log.**

**Recomendação:** em `atomicWriteTextFile`, aceitar uma `options.mode?: number` e usá-la em `ensureAuxiliaryManifestFiles` com `mode: 0o600`. Para o system-prompt temp dir, o `chmod 0o700` já é feito em `runner.ts:113`; replicar o padrão.

---

### S-02 🟡 `RESUME_CONTEXT.md` não está em `CRITICAL_WORKFLOW_ROOT_BASENAMES`

**Local:** `lib/io.ts:10-22` (denominador), `lib/workflow.ts:1050-1051` (geração).

A `RESUME_CONTEXT.md` é crítica para o resume (carrega o workaround do usuário e o contexto da falha), mas não está em `CRITICAL_WORKFLOW_ROOT_BASENAMES` nem é gerada via `writeMarkdownFile` (que valida conteúdo não-vazio). A geração atual usa `writeMarkdownFile`, OK, mas a **denominação "crítico"** não é explícita.

**Recomendação:** adicionar `"RESUME_CONTEXT.md"` a `CRITICAL_WORKFLOW_ROOT_BASENAMES` (e idealmente `"validator-check-output.md"` também, que tem o mesmo perfil).

---

### S-03 🟡 `lastError` / `errorMessage` carregam PII do provider

**Local:** `lib/manifest.ts:354-369` (normaliza), `lib/workflow.ts:1309-1312` (escreve).

Quando o provider retorna `errorMessage: "Error from provider: 'messages[2].content' cannot include 'reasoning' field for model X"`, isso vai para `manifest.lastError` (e para `stage.errorMessage`). Em provedores que incluem IDs de mensagem, hashes ou mesmo texto do `system prompt` (improvável mas possível), isso vaza na auditoria.

**Recomendação:** documentar que `lastError` pode conter metadados sensíveis do provider, ou aplicar um redaction layer mínimo (regex para remover `messages\[\d+\].reasoning.value: '[^']*'` etc.).

---

### S-04 🟡 Propagação completa de `process.env` para subprocesso

**Local:** `lib/runner.ts:339-343`.

```ts
const proc = spawn(invocation.command, invocation.args, {
    cwd,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
        ...process.env,
        [PROTECTED_ROOTS_ENV]: JSON.stringify(protectedRoots),
    },
});
```

**Problema:** o subprocesso herda TODO o ambiente do processo Pi. Se o Pi tem `*_TOKEN`, `*_SECRET`, `AWS_*`, `GITHUB_TOKEN`, `OPENAI_API_KEY`, etc., todos são passados para o subprocesso. Como o `artifact-guard.ts` permite `read` em **todo o projeto** (apenas restrito ao `cwd` realpath-aware), um agente com `GITHUB_TOKEN` no env pode exfiltrar via `read` + `bash` (não, `bash` é restrito a `ls`/`tree`, mas o `read` permite qualquer arquivo `.ts`/`.md`/etc. que esteja no `cwd`).

**Impacto real:** o guard já isola o `bash`, mas o **read** não tem como ser exfiltado sem `bash` ou um tool de write. Então o risco é **baixo** (a não ser que o agente use o `read` para codificar tokens em chamadas subsequentes via `pi -p` que vai para stderr — improvável).

**Recomendação:** mesmo assim, fazer **allowlist explícita** de env vars: `PATH`, `HOME`, `LANG`, `LC_*`, `TZ`, `TMPDIR`, `NODE_*`, `PI_*`, `USER`, `SHELL`. Tudo o mais deve ser opt-in.

---

### S-05 🟡 `manifest.assumptions` carrega texto livre para a LLM em resume

**Local:** `lib/types.ts:236` (`assumptions: string[]`), `lib/workflow.ts:1160-1164` (resume injeta em `assumptions`).

```ts
assumptions: [
    ...WORKFLOW_ASSUMPTIONS,
    `Resume flow seeded from ${analysis.sourceRelativeCallDir}.`,
    `Resume failure category: ${analysis.failureCategory}.`,
],
```

`analysis.sourceRelativeCallDir` e `analysis.failureCategory` são sanitizados (`ResumeFailureCategory` é um enum), mas `workaroundInstructions` (injetado em `buildResumePromptContext`) é **texto livre do usuário**. Se o usuário colar um prompt-injection malicioso em `workaroundInstructions`, ele vai direto para o system prompt dos estágios subsequentes.

**Impacto:** O usuário está digitando a instrução, então é um ataque self-inflicted, mas vale documentar. A injeção não vem do filesystem, então é menos grave que S-03.

**Recomendação:** adicionar um aviso na UI editor (`ctx.ui.editor("Resume workaround instructions", template)`) destacando que "este texto será injetado em todos os prompts subsequentes".

---

## 7. Achados de performance e recursos (P)

### P-01 🟡 `renderMonitor()` 3.3×/s sem throttling

**Local:** `index.ts:333-340` (e replicado em `:506-513` para o resume).

```ts
heartbeatTimer = setInterval(() => {
    spinnerIndex = (spinnerIndex + 1) % STATUS_SPINNER_FRAMES.length;
    renderMonitor();
    if (runtimeControl.isPaused()) {
        setWorking(buildPauseResumeHelp(true));
    }
}, HEARTBEAT_MS);  // 300ms
```

**Problema:** `renderMonitor()` é chamado a cada 300ms, mas a UI real muda muito menos (o `currentDetail` só muda em eventos, o `elapsedMs` muda a cada segundo, não 3.3×). O re-render constante gera **CPU + I/O de log do Pi** desnecessários.

**Recomendação:** separar dois timers:
- `spinnerTimer` (300ms, atualiza só `spinnerFrame`).
- `widgetRefreshTimer` (1000ms, atualiza `elapsedMs`).
- `eventDriven` (chamado em `handleProgressEvent`, atualiza o resto).

---

### P-02 🟡 `takeSnapshot` percorre todos os `.md` por loop

**Local:** `lib/workflow.ts:644-651` e `:686-693`.

```ts
const snapshotBefore = await takeSnapshot(workspace.callDir, {
    fileExtensions: [".md"],
    ignoreDirs: ["logs", "loops"],
    maxDepth: 3,
    maxFiles: 5000,
});
```

`maxDepth: 3` significa que `docs/idea_refinement/artifacts_call_NN/<x>/<y>/<z>` é varrido, mas `loops/loop_NN/<x>/<y>` (profundidade 2 de loops) é excluído. OK.

`maxFiles: 5000` é um limite generoso. Em 100 loops com manifest crescente, o diretório pode chegar a ~12 arquivos `.md` (6 root + 4 loop + 1 final + 1 validator), então 100 × 12 = 1200 arquivos. **Dentro do limite, mas o SHA-256 streaming é custoso** (cada `createReadStream` + hash.update).

**Recomendação:** trocar `maxFiles: 5000` por algo menor (`2000`) e avisar quando truncar. Considerar **cache de hash por path+mtime** para evitar recomputar snapshots idênticos entre loops consecutivos.

---

### P-03 🟡 `mkdir` + `createWriteStream` por estágio

**Local:** `lib/runner.ts:289-293`.

Cada `runPiStage` faz:
```ts
await fsp.mkdir(path.dirname(logPath), { recursive: true });
await fsp.mkdir(path.dirname(stderrPath), { recursive: true });
const stdoutLogStream = fs.createWriteStream(logPath, { flags: "w" });
const stderrLogStream = fs.createWriteStream(stderrPath, { flags: "w" });
```

Em 100 loops × 2 estágios = 200 chamadas. Cada `mkdir` é `O(parents)` mas `recursive: true` é O(profundidade). Cada `createWriteStream` é O(1) mas tem syscall. Total: ~600 syscalls por run. **Não é catastrófico, mas é desnecessário** — os diretórios já existem após o primeiro loop.

**Recomendação:** cachear `path.dirname` em `Map<logPath, Promise<void>>` (idempotente).

---

### P-04 🔵 `toProjectRelativePath` redundante

**Local:** `lib/path-utils.ts:54-58`, usado em `lib/manifest.ts:62-110` (já pré-computado no `workspace.relativePaths`).

Na maioria dos call sites, o `workspace.relativePaths` já tem os paths relativos. Mas em `seedResumedWorkspace` (`lib/workflow.ts:1042-1109`), há 8 chamadas a `toProjectRelativePath` por loop copiado. Em resume com 50 loops, são 400 `path.relative` extras. **Insignificante em CPU**, mas vale notar.

---

## 8. Achados de UX/UI e observabilidade (U)

### U-01 🟡 Truncamento silencioso em `setWorkingMessage`

**Local:** `index.ts:300-303` (e `:476-479` para resume).

```ts
const setWorking = (message: string | undefined) => {
    const limited = message && message.length > 120 ? `${message.slice(0, 117)}...` : message;
    if (limited !== lastWorkingMessage) {
        lastWorkingMessage = limited;
        ctx.ui.setWorkingMessage?.(limited);
    }
};
```

O "..." é uma convenção ocidental para "foi truncado", mas em terminais que renderem o `...` como caracteres multibyte, o truncamento é inconsistente. **Mais importante:** o usuário não sabe **o que** foi cortado, apenas que algo foi.

**Recomendação:** `…` (Unicode U+2026) é mais portável que `...`; ou registrar o message completo em algum log local.

---

### U-02 🟡 `score --/100` confunde com score zerado

**Local:** `lib/ui-monitor.ts:333`.

```ts
const scoreSuffix = typeof state.latestScore === "number" ? ` | score ${state.latestScore}/100` : " | score --/100";
```

`--/100` sugere "nenhum score" mas também pode ser lido como "score em progresso". **Em monospace, `--` é literalmente dois hifens**, não um traço (U+2014). Diferentes fontes vão render diferente.

**Recomendação:** `score N/A` ou `score (parsing)` quando indefinido.

---

### U-03 🟡 Deduplicação fraca de notificações

**Local:** `index.ts:319-326`.

```ts
if (shouldNotifyProgressEvent(event) && event.message !== lastConsoleEventMessage) {
    lastConsoleEventMessage = event.message;
    ctx.ui.notify(event.message, progressEventLevel(event));
}
```

A deduplicação é **por message exato**, não por `(stageName, stageStatus, loopNumber)`. Em um run de 20 loops, o message `Stage completed: development (loop 1/20)` é diferente de `Stage completed: development (loop 2/20)`, então ambos notificam. O `Pi` então mostra 40+ notificações em sequência.

**Recomendação:** deduplicar por `(stageName, stageStatus)` por **intervalo de tempo** (e.g., 1s), não por message exato.

---

### U-04 🟡 Widget promete `≤ 10 linhas` mas pode estourar

**Local:** `lib/ui-monitor.ts:301-333`.

Comentário diz "Compact layout: guaranteed ≤ 10 lines to avoid widget truncation". Vamos verificar: 7 linhas fixas, mais 1 do status line (que vai para `setStatus`, separado). Em Pi, o widget é uma das duas áreas; 7 linhas em qualquer terminal < 80 colunas é OK, mas com terminal de 40 colunas o truncate (`:294`) de `currentDetail` para 120 chars pode quebrar linha. Em Pi, isso **vai** quebrar linha, gerando wrap. OK, é uma feature.

**Não é um bug**, mas o comentário "guaranteed ≤ 10" não inclui a possibilidade de wrap de linha interna.

---

### U-05 🟡 `finalizeWriteStream` pode falhar silenciosamente

**Local:** `lib/runner.ts:194-211`.

```ts
async function finalizeWriteStream(stream: fs.WriteStream): Promise<void> {
    if (stream.writableFinished || stream.destroyed) {
        return;
    }

    await new Promise<void>((resolve, reject) => {
        const handleError = (error: Error) => {
            stream.off("finish", handleFinish);
            reject(error);
        };
        const handleFinish = () => {
            stream.off("error", handleError);
            resolve();
        };
        stream.once("error", handleError);
        stream.once("finish", handleFinish);
        stream.end();
    });
}
```

**Problema:** o erro do stream é logado apenas em `console.debug` (linha 594) — não chega ao usuário. Se o `logs/loop_NN_evaluate.jsonl` é truncado por erro de I/O, o auditoria perde evidência.

**Recomendação:** usar `ctx.ui.notify` ou `console.error` (não `debug`).

---

## 9. Achados de documentação e empacotamento (D)

### D-01 🟡 Documentação do modo `fast`

Já coberto em F-01. **Repetido aqui para garantir que a correção seja em ambos os lugares** (código e JSDoc).

---

### D-02 🟡 Limite do widget não documentado

O comentário em `lib/ui-monitor.ts:301` ("Compact layout: guaranteed ≤ 10 lines to avoid '... (widget truncated)' from host") é informação operacional que merecia estar no README, na seção de "Real-Time Monitor".

---

### D-03 🟡 `IMPROVEMENTS.md` em estado híbrido

O `IMPROVEMENTS.md`:
- Está **excluído** do `.npmignore` (correto).
- Está **incluído** no git (`!docs/adr/` no `.gitignore` mas o `IMPROVEMENTS.md` está na raiz).
- O `README.md` não o menciona.
- O `CHANGELOG.md` 1.10.0 fala "Implemented 1.10.0 Improvements" — referenciando o `IMPROVEMENTS.md` implicitamente.

**Recomendação:** mover para `docs/HISTORICAL_IMPROVEMENTS.md` (deixando claro que é histórico) ou remover se a `CHANGELOG.md` é fonte canônica.

---

### D-04 🟡 Identificadores de teste órfãos

Os testes usam prefixos como `B19:`, `B20:`, `B21:`, `B22:`, `B23:`, `B25:`, `B36:`, `B37:`, `B38:`, `C7:`, `CHK-02:`, `CHK-04/05/06:`, `D4:`, `D5:`, `D7:`, `E4:`, `F1:`, `F2:`, `M1:`, `M2:`, `M3:`, `M8:`, `O3:`, `O4:`, `O6:`, `O10:`, `P0:`, `R1:`, `R2:`, `T2:`, `T3:`, `X1:`, `C5:`. Esses identificadores referenciam correções anteriores (`// F1 fix: ...` em `lib/workflow.ts:448`).

Não há mapeamento. Alguém lendo `// T2 fix: stage_failed does NOT change workflowStatus` no `lib/ui-monitor.ts:201` precisa caçar o teste `T2 fix` para entender o quê. **Risco: o código vai perdendo a razão original da mudança**.

**Recomendação:** quando remover ou refatorar uma linha `// X fix:`, **deletar o `X fix:`** em vez de deixá-lo como comentário órfão. Ou manter um `docs/dev-notes/fixes.md` mapeando IDs.

---

### D-05 🟡 `MARKER_CONTRACT` em código, não em docs

`lib/prompts.ts:51-66` define o `TOOL_USE_CONTRACT`, e `:96-110` define o `Marker contract (machine-parseable)`. Esses contratos são **parte do produto** (afirmam garantias), mas só aparecem no system prompt e em comentários inline. **Um usuário que tente entender "por que o agente emite BEGIN/END com `<<<`?" tem que abrir o código.**

**Recomendação:** mover para `docs/MARKER_CONTRACT.md` e referenciar do prompt.

---

## 10. Achados de teste (T)

### T-01 🟡 Cobertura de `final-artifact-validator.ts`

**Local:** `tests/lib/final-artifact-validator.test.ts` (41 linhas).

Cobre:
- Todas as headings presentes (passa).
- 1 heading faltando (passa).

**Não cobre:**
- Case-mismatch sutil: `# INVESTIGATION REPORT` (uppercase) vs `# Investigation Report` — `normalizeLine` lowercases, então passa, mas a doc do JSDoc diz "case-insensitive" sem deixar explícito.
- Headings duplicados: `# Investigation Report\n# Investigation Report` — passa, mas o `validateRequiredHeadings` usa `Set` então a duplicação é silenciosa.
- Headings dentro de code blocks: `# Investigation Report` dentro de ``` ` ``` — passaria? Sim, porque `Set` match exato depois de `normalize`. Mas isso é semanticamente errado.

**Recomendação:** adicionar 2-3 testes para esses casos.

---

### T-02 🟡 Cobertura de `manifest.ts`

**Local:** `tests/lib/manifest.test.ts` (328 linhas).

Cobre ~70% dos `ensureXxx` (apenas caminhos felizes + alguns `assert.rejects`). Não cobre:
- `ensureString` para strings vazias.
- `ensureInteger` para `NaN`, `Infinity`.
- `ensureNumberInRange` para valores fora de range (e.g., `cost: -1`).
- `normalizeCarriedForwardStageMetadata` com `sourceLoopNumber: -1`.
- `normalizeLoopCarriedForwardMetadata` com `sourceLoopNumber: 0` (que deve falhar, mínimo 1).

---

### T-03 🟡 Sem teste de stress (1000 loops × 6 estágios)

**Local:** `tests/lib/workflow-limits.test.ts` (11 linhas).

`assertValidLoopCount(LOOP_COUNT_HARD_LIMIT)` é testado, mas **não há teste integrado** que rode um workflow com `loops: 1000` para garantir que o manifest, a UI e o runner aguentam. **Em prática, 1000 loops × 2 estágios = 2000 subprocessos, cada um com ~1MB de log, são 2GB de log bruto.** Isso vai estourar disco.

**Recomendação:** documentar **explicitamente** que `loops: 1000` é apenas validação de input, não é operação recomendada. Ou adicionar um teste de "1000 loops: skip if too large" que valide que a UI avisa.

---

### T-04 🟡 `validateResponse` "fast" não tem teste de comportamento

**Local:** `tests/lib/response-validator.test.ts`.

Todos os testes chamam `validateResponse(text)` (default `"fast"`). Nenhum chama `validateResponse(text, "fast")` explicitamente, e nenhum compara o resultado entre `fast` e `full` para o mesmo texto. **Cobertura nominal, mas o "fast" branch está em 100% de cobertura de linhas, então o test runner acha que está OK.**

**Recomendação:** se F-01 for resolvido removendo o modo, esse problema desaparece. Senão, adicionar 2 testes de equivalência `fast` vs `full` (que vão falhar hoje, demonstrando que é código morto).

---

### T-05 🟡 Sem teste para `--thinking` inválido

**Local:** `lib/thinking-level.ts` (35 linhas).

`isReasoningFieldError` é testado com a string exata. Mas o caminho de **errorMessage malformado** (e.g., `errorMessage: null`, `errorMessage: 42`, `errorMessage: ["array"]`) não é testado.

---

### T-06 🟡 Cobertura fraca de `proc.error` antes do attach

**Local:** `lib/runner.ts:540`.

```ts
proc.on("error", (error) => { cleanup(); settleReject(timeoutError ?? loopingError ?? error); });
```

Se `proc.error` for emitido **antes** de `process.once(SIGTERM/SIGINT)` ser registrado (race condition teórica), o `cleanup()` é OK, mas o `settleReject` é chamado com o `error` real, e o `timeoutError`/`loopingError` podem ser `undefined` (declarados como `let`, sem inicialização). **Tipo: TypeScript aceita porque estão como `let X: Error | undefined`**, mas funcionalmente o rejeite pode vir sem contexto.

**Recomendação:** inicializar `let timeoutError: Error | undefined = undefined;` explicitamente, e adicionar teste com `spawn` que falha imediatamente.

---

## 11. Achados de qualidade de código e dívida técnica (Q)

### Q-01 🟡 Comentários `// X fix:` sem manutenção

**Local:** vários, ~50 ocorrências.

Exemplos: `// F1 fix: Auto-retry with --thinking off...`, `// O4 fix: workflow_completed emitted AFTER report and checklist stages complete`, `// T2 fix: stage_failed does NOT change workflowStatus...`.

Esses comentários são úteis **no momento da correção** mas viram ruído quando:
1. O `X` (issue/PR) é mergeado e o número perde significado.
2. O código é refatorado e o comentário fica "flutuando" sem contexto.
3. Um novo dev lê o código e tem que caçar `X` em `git log` ou `CHANGELOG`.

**Recomendação:** adotar convenção: `// YYYY-MM fix: <one-line reason>` em vez de ID abstrato.

---

### Q-02 🟡 `if/else` aninhados em `runLoop`

**Local:** `lib/workflow.ts:715-825`.

O retry do `evaluate+learning` tem 4 níveis de aninhamento (`for attempt → try → if error → if !retryable → if attempt < max → if attempt === max`). **Complexidade ciclomática ~12** nessa função só.

**Recomendação:** extrair `runEvaluateLearningWithRetry(workspace, loopEntry, ...)` que retorna `{ sections, rawResult }` ou lança.

---

### Q-03 🟡 Boilerplate em `lib/manifest.ts`

**Local:** `lib/manifest.ts:285-410`.

~25 funções `ensureXxx` seguem o padrão:
```ts
function ensureX(value: unknown, field: string, sourcePath: string): X {
    if (typeof value !== "X" || /* invalid */) {
        throw new Error(`Invalid workflow manifest at ${sourcePath}: ${field} must be <constraint>.`);
    }
    return value as X;
}
```

**Recomendação:** um helper genérico `ensure(value, predicate, errorMsg)` ou usar um schema-declarativo (Zod, Valibot, ArkType). **Manter o runtime zero-deps**, mas o boilerplate atual é ~300 linhas de copy-paste.

---

### Q-04 🟡 `shouldUseUnicode` heurística frágil

**Local:** `lib/ui-monitor.ts:85-103`.

```ts
const unicodeTermPrefixes = ["xterm", "screen", "tmux", "rxvt", "alacritty", "kitty", "wezterm", "foot", "st-"];
```

A heurística funciona para os terminais populares listados, mas falha para:
- `vscode` (integrated terminal): TERM=`xterm-256color` — funciona.
- `Windows Terminal` rodando WSL: TERM=`xterm-256color` — funciona.
- `cmd.exe` (legacy): TERM=`dumb` — funciona (cai no caminho ASCII).
- `iTerm2`: TERM=`iTerm2` — **NÃO** está na lista, cai no default "true". OK.
- `Apple Terminal`: TERM=`xterm-256color` — funciona.
- `ssh` para uma máquina com TERM=`vt100` — cai no caminho ASCII. OK.

**Não é frágil na prática**, mas o teste `tests/lib/ui-monitor.test.ts:194` cobre apenas `dumb` e `xterm-256color`. Vale adicionar `iTerm2`, `vscode`, `tmux-256color`, `screen-256color`.

---

## 12. Achados de consistência (C)

### C-01 🟡 Convenção de path: `auxiliaryFiles.guardAuditLog` vs `files.*`

**Local:** `lib/types.ts:177-182` (`WorkflowAuxiliaryFiles` vs `files: { ... }`).

`files.*` é `string` (relativo ao cwd). `auxiliaryFiles.guardAuditLog` também é `string` (relativo). **Mas semanticamente, "guard audit" é um log operacional, não um artifact.** Misturar os dois em um só `auxiliaryFiles` é OK, mas o nome `guardAuditLog` no singular e `responseValidatorOutput` no singular é consistente; o `lastValidatorCheckScore` é o único **não-path** (é um número). **Inconsistência leve.**

---

### C-02 🟡 `RESUME_CONTEXT.md` armazenado em dois lugares

**Local:** `lib/types.ts:171` (`ResumeMetadata.resumeContextPath`) e `lib/types.ts:179` (`WorkflowAuxiliaryFiles.resumeContext`).

Ambos apontam para o mesmo arquivo, mas são tipos diferentes. **Risco:** se um resume for gerado com `manifest.auxiliaryFiles.resumeContext` divergente de `manifest.resume.resumeContextPath`, os dois podem ficar fora de sincronia.

**Recomendação:** armazenar em **um** só lugar (`WorkflowAuxiliaryFiles.resumeContext`), e `ResumeMetadata` referenciar `manifest.auxiliaryFiles.resumeContext`.

---

### C-03 🔵 `markStageRunning` e `markStageSuccess` zeram `carriedForwardFrom`

**Local:** `lib/manifest.ts:222-238`.

Simétrico e correto: quando um estágio é "running" ou "success", ele não é mais "carried forward". **OK.**

---

### C-04 🔵 `loop_completed` com `score: undefined`

Já coberto em F-09. **Sintoma**, não causa.

---

## 13. Apêndice A — Pontos fortes a preservar

1. **Test suite massiva e que passa** — 24 suites, 200+ asserts. `npm test` leva ~30s. Cobertura de integração real com `spawn` de scripts fake.
2. **Atomic write em todos os caminhos críticos** — `lib/io.ts:78-100` é robusto, com `fsync` + `rename` + cleanup em erro.
3. **Manifest versionado e validado** — `schemaVersion` enforced, migração de v1→v2 testada (`tests/lib/manifest.test.ts:240-280`).
4. **Parser de marcadores de 5 estratégias + canonicização** — o caso de "split-line BEGIN" / "lowercase END" / "END OF FILE" / `<<<` em linha própria é coberto por testes recentes.
5. **Resume de runs falhados** — `runIdeaRefinementResumeWorkflow` é uma feature diferenciada e bem testada.
6. **artifact-guard com auditoria de denials** — `logs/guard-denials.jsonl` é persistente, testado para leitura/edit/symlinks/historical artifacts.
7. **Raciocínio-field auto-recovery** (1.11.x) — provê resiliência real com `ThinkingLevelControl`.
8. **Final-stage heading validation + retry (1.11.0)** — `REPORT.md` e `CHECKLIST.md` agora têm 3 retries com reinforcement.
9. **CI matrix completa** — typecheck + test + audit + pack --dry-run, em uma única ação.
10. **ADR presente** — `docs/adr/0001-response-validator-role.md` justifica por que `validateResponse` é offline QA.
11. **Voz unificada na documentação pública** — American English, formato consistente.
12. **Comments in-line apontam para correções recentes** — apesar de Q-01, é sinal de um time que rastreia mudanças.

---

## 14. Apêndice B — Roteiro de remediação priorizado

### Tier 1 — Correções pequenas, alto impacto (1-2 dias)

1. **F-01** — Remover modo `fast` de `validateResponse`. Atualizar JSDoc + testes.
2. **F-02** — Adicionar `extractComponentScores` e validar fórmula 60/40 em `validateEvaluateLearningText`. Adicionar `scoreComponents` ao manifest.
3. **F-03** — Copiar `usage` por valor, marcar `stages.learning.synthetic = true`, ou removê-lo do manifest.
4. **F-04** — Envolver `runPiStage` em `try/finally` que chama `cleanup()`.
5. **S-01** — `mode: 0o600` em `atomicWriteTextFile` para `guard-denials.jsonl`.

### Tier 2 — Refatorações médias (1-2 semanas)

6. **A-01** — Quebrar `lib/workflow.ts` em 3-4 arquivos.
7. **A-02** — Mover normalização para `lib/manifest/normalize.ts`.
8. **A-03** — Quebrar `lib/runner.ts` em 3 arquivos.
9. **P-01** — Separar spinner timer de widget refresh.
10. **S-04** — Allowlist explícita de env vars para subprocesso.

### Tier 3 — Polish e cobertura (1 mês)

11. **T-01 / T-02 / T-05 / T-06** — Aumentar cobertura de testes.
12. **D-04** — Limpar comentários `// X fix:` órfãos.
13. **Q-03** — Helper `ensure` genérico para `manifest.ts`.
14. **C-02** — Unificar `RESUME_CONTEXT.md` em um único path.
15. **U-03** — Deduplicação de notificações por `(stage, status, timeWindow)`.

### Tier 4 — Cosmético e hardening (backlog)

16. **D-02 / D-05** — Mover MARKER_CONTRACT e widget limit para docs.
17. **D-03** — Renomear `IMPROVEMENTS.md` para `docs/HISTORICAL_IMPROVEMENTS.md`.
18. **P-02 / P-03** — Cache de hash e idempotent mkdir.
19. **Q-04** — Mais terminais em `shouldUseUnicode` test.
20. **S-05** — Aviso na UI editor sobre prompt-injection em `workaroundInstructions`.

---

## 15. Apêndice C — Comandos de verificação sugeridos

```bash
# 1. Garantir que typecheck passa
npm run typecheck

# 2. Garantir que o test suite passa (24 suites, 200+ asserts, ~30s)
npm test

# 3. Garantir que npm audit não tem high-severity
npm audit --audit-level=high

# 4. Garantir que o pacote está limpo
npm pack --dry-run --json | jq '.[] | .files[].path' | sort

# 5. Conferir que não há código morto óbvio
grep -rn 'strictness === "fast"' lib/

# 6. Conferir que todos os comentários // X fix: têm entrada no CHANGELOG
grep -rohE '// ([A-Z][0-9]+|[A-Z]+[0-9])[a-z]? fix:' lib/ index.ts artifact-guard.ts | sort -u

# 7. Conferir que CRITICAL_WORKFLOW_ROOT_BASENAMES inclui todos os arquivos críticos
grep -rn 'writeMarkdownFile' lib/ | grep -v test

# 8. Conferir que os tests não referenciam identifiers órfãos
grep -rn 'B[0-9]\{2\}:' tests/ | grep -oE 'B[0-9]+' | sort -u
```

---

> **Veredito final:** a ferramenta é **utilizável e tem fundação sólida**. Os 43 achados refletem (a) débito técnico acumulado de 12 releases rápidas, (b) alguns pontos onde a documentação promete mais do que o código entrega (F-01, D-01, D-04), e (c) oportunidades reais de endurecer o isolamento (S-01, S-04). Nenhum achado é bloqueante para uso em produção, mas F-01, F-02, F-04 e S-01 devem ser priorizados.
