/** What the panel draws: runner.json as last read, the clock at the last frame, and nothing when there is no run to show. */
export type PanelFrame = { source: string; now: number }

declare module 'claude-code' {
  interface PluginState {
    'idea-refinement': { frame: PanelFrame | null }
  }
}
