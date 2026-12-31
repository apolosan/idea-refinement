/**
 * Draws the progress of a run above the prompt and gives the skills their short names.
 * It only reads runner.json. A run never depends on it: any failure here just draws nothing.
 */
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Tone } from '../lib/bars.ts'
import { renderProgress } from '../lib/progress-view.ts'
import { isStale, isUnfinished, parseRunStatus, RUN_STATUS_PATH, stateAt } from '../lib/run-status.ts'

const POLL_MS = 2_000
const FRAME_MS = 250
const FRAMES_PER_READ = 4
const SHOW_FINISHED_MS = 60_000
const SHOW_INTERRUPTED_MS = 3_600_000

const frame = atom({ plugin: 'idea-refinement', key: 'frame' } as const, null)

const COLORS: Partial<Record<Tone, string>> = { success: 'success', error: 'error', accent: 'claude' }

/** `live` asks for animation frames; a finished run stays for a while and then leaves. */
function classify(source: string, now: number): 'live' | 'still' | 'none' {
  const status = parseRunStatus(source)
  if (!status) return 'none'
  const age = now - status.updatedAt
  if (isStale(status, now)) return age < SHOW_INTERRUPTED_MS ? 'still' : 'none'
  if (isUnfinished(status)) return 'live'
  return age < SHOW_FINISHED_MS ? 'still' : 'none'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Claude Code names a plugin's skill `/idea-refinement:idea-refine`; these are the names used everywhere else.
    await $.command.register({ name: 'idea-refine', description: 'Refine an idea in loops / Refina uma ideia em ciclos', argumentHint: '<idea>' }).catch(() => {})
    await $.command.register({ name: 'idea-refine-resume', description: 'Resume a failed run / Retoma uma execução que falhou', argumentHint: '<NN>' }).catch(() => {})
    await $.command.register({ name: 'idea-refine-status', description: 'Show the progress / Mostra o andamento' }).catch(() => {})
    await $.command.register({ name: 'idea-refine-pause', description: 'Pause or continue / Pausa ou continua' }).catch(() => {})
    await $.command.register({ name: 'idea-refine-stop', description: 'Stop the run / Encerra a execução' }).catch(() => {})

    const path = `${await $.session.root()}/${RUN_STATUS_PATH}`
    let source = ''
    let drawn: string | undefined
    let frames = 0
    let animation: { cancel: () => void } | undefined

    const draw = async () => {
      const now = await $.clock.now()
      const kind = classify(source, now)
      if (kind === 'live') animation ??= $.clock.every(FRAME_MS, step)
      else {
        animation?.cancel()
        animation = undefined
      }
      // Nothing moves in a still panel, so it is drawn once per content.
      const content = kind === 'live' ? undefined : kind === 'still' ? source : ''
      if (content !== undefined && content === drawn) return
      drawn = content
      await update($, frame, () => (kind === 'none' ? null : { source, now }))
    }
    const load = async () => {
      source = await $.fs.read(path).catch(() => '')
    }
    const step = async () => {
      frames += 1
      if (frames % FRAMES_PER_READ === 0) await load()
      await draw()
    }
    $.clock.every(POLL_MS, async () => {
      if (animation) return
      await load()
      await draw()
    })
    return next(e)
  })

  on('command.run', { command: /^idea-refine(-resume|-status|-pause|-stop)?$/ }, async ($, e) => {
    // Not awaited: the skill starts once this command has ended.
    $.clock.after(0, () => $.command.run({ command: `idea-refinement:${e.command}`, args: e.args }).then(() => {}))
    return { text: '' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const current = await read($, frame)
    const status = current && parseRunStatus(current.source)
    if (!current || !status || e.props.hasSurvey || e.props.isCollapsed) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const lines = renderProgress(stateAt(status, current.now), {
      language: status.language,
      width: e.props.bodyColumns,
      tick: Math.floor((current.now / 1000) * 30),
      unicode: true,
      interrupted: isStale(status, current.now),
      maxRows: Math.min(6, e.props.maxRows),
    })
    return (
      <Box flexDirection="column">
        {lines.map(line => (
          <Text wrap="truncate">
            {line.map(([text, tone]) => (
              <Text color={COLORS[tone]} bold={tone === 'bright'} dimColor={tone === 'dim'}>
                {text}
              </Text>
            ))}
          </Text>
        ))}
      </Box>
    )
  })
}
