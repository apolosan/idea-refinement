# Idea Refinement

[English](README.md) | **Português**

Refina uma ideia em ciclos obrigatórios de desenvolvimento, avaliação crítica e aprendizado, e entrega um relatório e um checklist de ações priorizadas. Funciona como **plugin do [Claude Code](https://code.claude.com)** e como **extensão do [Pi](https://pi.dev)**, com artefatos em **inglês** ou **português do Brasil**.

```text
/idea-refine um app para dividir a limpeza da casa entre colegas
```

```text
idea-refinement · 07 · executando · 12m41s · nota 74/100
▃▆█▅▂▄▇▆▃▅█▆▂▄▇▅▃▆▇▄▁▁▁▁▁▁▁▁▁▁▁▁  61% · 8 de 13 etapas
✔ Artefatos iniciais                 1m52s
✔ Ciclos 1 a 3 de 5                  8m20s
⠹ Ciclo 4 · avaliação                0m38s   usando Read lib/workflow.ts
· Relatório   · Checklist de ações
```

Serve para ideias cruas e para problemas: um bug, uma decisão de arquitetura, uma dúvida de produto. A ordem das etapas é imposta por código, não pelo agente. É lento de propósito: uma execução de 1 ciclo leva de 3 a 10 minutos.

## Instalar

Nos dois hosts é preciso ter **Node.js 22.6 ou mais novo**.

### Claude Code

No terminal (Claude Code 2.1.323 ou mais novo):

```bash
claude plugin install idea-refinement --marketplace apolosan/idea-refinement
```

Ou dentro de uma sessão:

```text
/plugin install idea-refinement --marketplace apolosan/idea-refinement
```

No VS Code, digite `/plugins`, adicione o marketplace `apolosan/idea-refinement` e instale o plugin.

Para atualizar: `claude plugin update idea-refinement@apolosan`. Para atualizar sozinho, abra `/plugin` → **Marketplaces** → `apolosan` → **Enable auto-update**. Para remover: `claude plugin uninstall idea-refinement@apolosan`.

### Pi

```bash
pi install npm:@apolosan/idea-refinement
```

Use `-l` para instalar só no projeto atual. Para atualizar: `pi update --extensions`. Para remover: `pi remove npm:@apolosan/idea-refinement`.

## Usar

| Comando | O que faz |
|---|---|
| `/idea-refine <ideia>` | Refina a ideia. Pergunta o que faltar: idioma e número de ciclos |
| `/idea-refine-resume <NN>` | Continua uma execução que falhou ou foi encerrada, a partir do último ciclo consistente |
| `/idea-refine-pause` | Pausa, ou continua se estiver pausada (Linux e macOS) |
| `/idea-refine-stop` | Encerra a execução. Ela pode ser retomada |
| `/idea-refine-status` | Só no Claude Code: mostra o andamento em texto |

No Pi, use `Ctrl+Alt+P` para pausar e `Ctrl+Alt+X` para encerrar: o Pi segura os comandos digitados até a execução terminar.

No Claude Code, a execução segue em segundo plano e você pode continuar trabalhando. Ao sair, o Claude Code pergunta se deve encerrá-la; uma execução encerrada pode ser retomada. Se outro plugin ocupar um nome curto, use o nome completo, como `/idea-refinement:idea-refine`.

### Imagens, áudio, vídeo e documentos

Cite o arquivo em qualquer ponto da ideia ou cole uma imagem com Ctrl+V:

```text
/idea-refine melhore este fluxo: rascunho.png
/idea-refine "~/Vídeos/demo do produto.mp4" foque no onboarding
/idea-refine reuniao.mp3
```

| Tipo | Claude Code | Pi |
|---|---|---|
| PNG, JPEG, GIF, WebP | Sim | Se o modelo aceitar imagens |
| PDF | Sim | Só o texto, exige `pdftotext` |
| Texto, Markdown | Sim | Sim |
| Áudio | Transcrição, exige `whisper` | Direto nos modelos Gemini pela API do Google; nos demais, exige `whisper` |
| Vídeo | Até 20 quadros, exige `ffmpeg`; a fala exige `whisper` | Direto nos modelos Gemini pela API do Google; nos demais, como no Claude Code |

Se não houver como enviar um arquivo, a execução para antes de gastar e explica o motivo. Limites: 10 arquivos, 20 MB cada. No Claude Code, se a imagem colada vier sem o caminho, ele é pedido a você.

## Configurar

Tudo funciona sem configurar nada. As três opções significam o mesmo nos dois hosts:

| Opção | Padrão | Claude Code | Pi (variável de ambiente) |
|---|---|---|---|
| Idioma: `ask` (perguntar), `en-US`, `pt-BR` | `ask` | `language` | `IDEA_REFINEMENT_LANGUAGE` |
| Ciclos sugeridos, de 1 a 1000 | `5` | `default_loops` | `IDEA_REFINEMENT_DEFAULT_LOOPS` |
| Modelos de reserva, separados por vírgula | nenhum | `fallback_models` | `IDEA_REFINEMENT_FALLBACK_MODELS` |

No Claude Code, mude em `/plugin` → **Installed** → `idea-refinement` → **Configure options**.

### Modelos, provedores e raciocínio

A execução usa o modelo e o nível de raciocínio da sua sessão, repassados como estão. Por isso, modelos novos funcionam sem atualização.

- **Claude Code**: o que o seu Claude Code usar, inclusive assinatura, API, Amazon Bedrock, Google Cloud, Microsoft Foundry e gateways.
- **Pi**: qualquer provedor, inclusive os de `models.json` e os registrados por extensões.

Quando um provedor recusa um pedido, a execução se adapta em vez de falhar, avisa e registra em `run.json`:

| Problema | O que acontece |
|---|---|
| Nível de raciocínio recusado | Desce um nível por vez, até desligar |
| Modelo não encontrado | Claude Code: seu modelo padrão. Pi: mais uma tentativa com as suas extensões |
| Sobrecarga, limite de taxa, rede | Espera 30 s e depois 120 s |
| Continua falhando ou acabou a cota | Próximo modelo da **sua** lista de reserva, se houver |
| Login ou cobrança | Para e diz como retomar |

Ela nunca troca para um modelo ou provedor que você não escolheu.

## Custo, privacidade e segurança

- **Custo**: uma execução com N ciclos inicia 3 + 2N processos de agente, mais um com anexos, além das repetições. Eles consomem o seu plano ou crédito de API. Acima de 20 ciclos, é pedida uma confirmação. O custo informado pelo provedor aparece no fim. Como referência, 1 ciclo com uma imagem no Claude Haiku 5.5 custou US$ 0,10.
- **Privacidade**: a ideia e os anexos vão para o provedor do modelo que você usa, e para mais ninguém. Não há telemetria. Cópias dos anexos ficam em `media/`, na pasta da execução: confira antes de versionar `docs/idea_refinement/`.
- **Agentes só de leitura**: os agentes não editam arquivos, não executam comandos que alterem algo e não leem fora do projeto, nem por links simbólicos. Tentativas negadas vão para `logs/guard-denials.jsonl`. Eles podem ler qualquer arquivo dentro do projeto, então não deixe segredos nele.

## Resultado

Cada execução tem a própria pasta, `docs/idea_refinement/artifacts_call_NN/`:

```text
REPORT.md, CHECKLIST.md       resultado final
IDEA.md, MEDIA.md, media/     o que você forneceu
DIRECTIVE.md, CRITERIA.md, DIAGNOSIS.md, METRICS.md
LEARNING.md, BACKLOG.md, RESPONSE.md, FEEDBACK.md     versão mais recente
loops/loop_NN/                versão de cada ciclo
validator-check-output.md     checagem de qualidade, só informativa
run.json, logs/               manifesto e logs
```

Os nomes dos arquivos são iguais nos dois idiomas; o conteúdo segue o idioma escolhido.

## Como funciona

1. **Artefatos iniciais**: uma diretriz, critérios, um diagnóstico, métricas e um backlog. Um sorteio define a política: 80% otimização, 20% criatividade/exploração. A diretriz não muda mais.
2. **Cada ciclo**: um agente desenvolve a ideia em `RESPONSE.md`; outro avalia, dá uma nota de 1 a 100 e atualiza o aprendizado e o backlog.
3. **No fim**: um relatório e um checklist.

Cada etapa é um processo separado, com contexto limpo. O código valida cada saída, repete a etapa quando falta algo ou o idioma está errado, e grava os arquivos ele mesmo. As decisões de projeto estão em [`docs/adr`](docs/adr) (em inglês).

## Ajuda

Veja [Solução de problemas](docs/TROUBLESHOOT.pt-BR.md) ou [abra uma issue](https://github.com/apolosan/idea-refinement/issues).

O Windows funciona, mas sem pausa. Os modos chat e Cowork do Claude não são suportados.

## Desenvolvimento

```bash
npm ci
npm run release:check                               # tipos, testes, auditoria e pacote
claude plugin validate --strict plugins/idea-refinement
claude plugin test plugins/idea-refinement
claude --plugin-dir plugins/idea-refinement         # experimentar sem instalar
```

`plugins/idea-refinement/lib` é o núcleo comum aos dois hosts; `index.ts` o adapta ao Pi, e `plugins/idea-refinement/cli.ts`, ao Claude Code.

## Licença

MIT. A barra de progresso é adaptada do [cli-kit](https://github.com/benjilx/cli-kit) (MIT).
