# Solução de problemas

[English](TROUBLESHOOT.md) | **Português**

## O painel de progresso não aparece (Claude Code)

A execução não depende do painel. Use `/idea-refine-status` para ver o andamento em texto.

- Os mods podem estar desligados pela sua organização, ou os hooks, por `disableAllHooks` nas suas configurações. Os nomes curtos vêm do mesmo mod; nesse caso, use os completos, como `/idea-refinement:idea-refine`.
- O painel mostra uma execução concluída por um minuto e uma interrompida por uma hora.
- Reinicie o Claude Code depois de instalar ou atualizar o plugin.

## `node: command not found` ou `bad option: --experimental-strip-types`

O plugin exige Node.js 22.6 ou mais novo no `PATH` que o Claude Code enxerga. Instale em [nodejs.org](https://nodejs.org) e abra um novo terminal. Nada foi gasto.

## `Not logged in` ou outro erro de acesso

Cada etapa inicia o próprio processo `claude` ou `pi`, com o seu login. Abra o `claude` (ou o `pi`) no mesmo terminal, faça login e use `/idea-refine-resume <NN>`.

Se as suas configurações executam comandos em um sandbox sem rede, as etapas não alcançam o modelo. Libere o acesso à rede para o runner.

## Limite de uso atingido

A execução tenta o próximo modelo da sua lista de reserva, se você configurou uma. Senão, ela para; retome depois que o limite for renovado.

## A execução foi interrompida

Fechar o Claude Code ou desligar o computador encerra a execução. `/idea-refine-resume <NN>` continua do último ciclo consistente; o `NN` é o número em `artifacts_call_NN`.

## Uma etapa se repete várias vezes

Faltou na saída uma seção, uma nota ou um título, ou ela veio no idioma errado. Cada etapa se repete um número limitado de vezes. Se continuar falhando, use um modelo mais capaz. As saídas rejeitadas ficam em `*-raw-attempt-N.md`, na pasta da execução.

## Uma troca que eu não esperava

Toda troca de modelo ou de nível de raciocínio aparece como aviso e fica registrada em `fallbacks`, no `run.json`. Só modelos da sua própria lista são usados como substitutos.

## Um arquivo não foi aceito

- `não corresponde à extensão`: o conteúdo é de outro tipo. Converta o arquivo em vez de renomeá-lo.
- Falta `pdftotext`, `ffmpeg` ou `whisper`: instale a ferramenta, escolha um modelo que aceite o arquivo ou descreva o conteúdo em texto. O plugin não instala nada sozinho.

Problemas corrigidos em versões antigas estão descritos na [página em inglês](TROUBLESHOOT.md#fixed-in-earlier-versions).
