import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'idea-refinement',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

const T0 = 1_000_000

function runner(state: Record<string, unknown> = {}, rest: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    pid: 10,
    updatedAt: T0,
    language: 'pt-BR',
    state: {
      workflowStatus: 'running',
      relativeCallDir: 'docs/idea_refinement/artifacts_call_07',
      requestedLoops: 2,
      completedLoops: 1,
      currentLoop: 2,
      currentStage: 'develop',
      bootstrapStatus: 'success',
      loopStageStatuses: { develop: 'running', evaluate: 'pending', learning: 'pending', report: 'pending', checklist: 'pending' },
      latestScore: 74,
      elapsedMs: 60_000,
      ...state,
    },
    ...rest,
  })
}

type Test = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>

/** Starts a session over a runner.json the test can change, and reads what the band shows. */
async function start($: Test[0], on: Test[1], file: { text?: string; path?: string }) {
  const clock = mock.clock(on, { now: T0 })
  const commands: string[] = []
  on('session.root', () => ({ value: '/project' }))
  on('fs.read', (_, e) => {
    file.path = e.path
    if (file.text === undefined) throw new Error('ENOENT')
    return { value: file.text }
  })
  on('command.register', (_, e) => {
    commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>nothing</Text>
  })
  await $.session.start({ cwd: '/project/sub', surface: 'terminal', isInteractive: true })
  const shown = async () => {
    const ui = await $.ui.mount(BAND)
    const text = (await ui.findAll({ type: 'Text' })).map(element => element.text).join('\n')
    await ui.unmount()
    return text
  }
  return { clock, commands, shown }
}

test('a running run is drawn from the project root and keeps moving', async ($, on) => {
  const file: { text?: string; path?: string } = { text: runner() }
  const { clock, shown } = await start($, on, file)
  await clock.advance(2_000)
  expect(file.path).toBe('/project/docs/idea_refinement/runner.json')
  const first = await shown()
  expect(first).toMatch(/07 · executando · 1m02s · nota 74\/100/)
  expect(first).toMatch(/42% · 3 de 7 etapas/)
  expect(first).toMatch(/Ciclo 2 · desenvolvimento/)
  await clock.advance(500)
  expect(await shown()).not.toBe(first)
})

test('a paused run does not move, and a finished one leaves after a minute', async ($, on) => {
  const file = { text: runner({ isPaused: true }) }
  const { clock, shown } = await start($, on, file)
  await clock.advance(2_000)
  const paused = await shown()
  expect(paused).toMatch(/pausado · 1m00s/)
  await clock.advance(500)
  expect(await shown()).toBe(paused)

  file.text = runner({ workflowStatus: 'success', completedLoops: 2 }, { updatedAt: T0 + 3_000 })
  await clock.advance(3_000)
  expect(await shown()).toMatch(/concluído[\s\S]*100%/)
  await clock.advance(61_000)
  expect(await shown()).toBe('nothing')
})

test('a run whose process died shows how to resume it', async ($, on) => {
  const { clock, shown } = await start($, on, { text: runner() })
  await clock.advance(14_000)
  expect(await shown()).toMatch(/interrompido[\s\S]*idea-refine-resume 07/)
})

test('nothing is drawn without a run, or for a file it does not understand', async ($, on) => {
  const file: { text?: string } = {}
  const { clock, shown } = await start($, on, file)
  for (const text of [undefined, '{"schemaVersion":1,"pid"', '{}', 'null', runner({}, { schemaVersion: 2 })]) {
    file.text = text
    await clock.advance(2_000)
    expect(await shown()).toBe('nothing')
  }
})

test('the short names run the skills', async ($, on) => {
  const ran: string[] = []
  on('command.run', (_, e) => {
    ran.push(`${e.command} ${e.args}`)
    return { text: '' }
  })
  const { clock, commands } = await start($, on, {})
  expect(commands.sort()).toEqual(['idea-refine', 'idea-refine-pause', 'idea-refine-resume', 'idea-refine-status', 'idea-refine-stop'])
  await $.command.run({ command: 'idea-refine', args: 'uma ideia', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  await clock.advance(1)
  expect(ran).toEqual(['idea-refinement:idea-refine uma ideia'])
})
